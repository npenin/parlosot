import { storedValueType } from './_stored-value.js';
import { hiddenConstructorArgumentsOf } from '../../../runtime-classes.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { TernaryExpression } from '../../../../parser/expressions/ternary-expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import type { Statement } from '../../../../parser/statements/index.js';
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Type } from './_types.js';
import { applyFacts, factsOf, widen } from './_narrowing.js';
import { isAssignableTo, isImplicitlyConvertible, typesEqual, unionOf } from './_type-match.js';
import { arrayElementOf } from './_types.js';
import { insertImplicitCast } from './_implicit-casts.js';
import { iteratorBesideArray } from '../../../plugins/ecmascript-base/collection-as-array.js';

/**
 * `type`, or the class `other` when `type` is only its name: in modules that import each other a class may not be known yet where `undefined as C`
 * is read, while a call that gives one is typed by the class. The two are one type, not a union.
 */
function classNamedBy(type: Type<any>, other: Type<any>): Type<any>
{
    return type.kind === 'typeRef' && !type.base && !type.modulePath && !type.typeArgs?.length
        && other.kind === 'class' && !other.classValue && !other.typeParams?.length && other.name === type.name ? other : type;
}

export class TypeInferenceTernaryExpressionWalkerPlugin

    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & TernaryExpression, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & TernaryExpression
        {
            return 'type' in expression && expression.type === ExpressionType.TernaryExpression;
        },

        function (
            expression: Located & TernaryExpression,
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>
        )
        {
            const condition = walker.inferType(expression.first as ExpressionLite as LocatedASTNode, context, walker);
            augmentResults(context, condition);
            // an operator may hand back a new node (it owns the type, and the narrowing it carries)
            if (condition.success && condition.output)
                expression.first = condition.output as any;

            const facts = factsOf(context.getType(expression.first));

            // the scope is keyed by the branch node that opened it: inference may replace the branch afterwards
            const secondBranch = expression.second as LocatedASTNode;
            const thirdBranch = expression.third as LocatedASTNode;
            if (facts.length)
                applyFacts(context, secondBranch, facts, 'whenTrue');
            try
            {
                const second = walker.inferType(expression.second as ExpressionLite as LocatedASTNode, context, walker);
                augmentResults(context, second);
                if (second.output)
                    expression.second = second.output as any;
            }
            finally
            {
                if (facts.length)
                    context.exitScope(secondBranch);
            }
            if (facts.length)
                applyFacts(context, thirdBranch, facts, 'whenFalse');
            try
            {
                const third = walker.inferType(expression.third as ExpressionLite as LocatedASTNode, context, walker);
                augmentResults(context, third);
                if (third.output)
                    expression.third = third.output as any;
            }
            finally
            {
                if (facts.length)
                    context.exitScope(thirdBranch);
            }
            let inferredType: Type<any> | undefined;

            const inferred = (node: ExpressionLite): ExpressionLite => { const result = walker.inferType(node as unknown as LocatedASTNode, context, walker); augmentResults(context, result); return (result.output ?? node) as ExpressionLite; };
            expression.second = (iteratorBesideArray(expression.second as ExpressionLite, expression.third as ExpressionLite, context, inferred) ?? expression.second) as never;
            expression.third = (iteratorBesideArray(expression.third as ExpressionLite, expression.second as ExpressionLite, context, inferred) ?? expression.third) as never;

            // widen(): a ternary branch might itself be a narrowing
            // expression (e.g. `cond ? x instanceof Foo : false`) — the
            // ternary's OWN type should be the real value type (boolean),
            // not a leaked NarrowType from one of its branches.
            for (const branch of [expression.second, expression.third] as Located[])
                if (!context.getType(branch as ExpressionLite))
                    return context.reportRecoverableError('Could not determine the type of a ternary branch', branch.loc) as never;
            // a reference to a class with one shared copy for reference types (`Map<string, number>`) stays one: specialized, its methods would take `string` and `number`
            // where the shared class takes boxes, and the calls on the result would skip the boxing
            const resolveBranch = (type: Type<any>): Type<any> =>
                type.kind === 'typeRef' && (type as { base?: { kind?: string } }).base?.kind === 'class' && type.typeArgs?.length && hiddenConstructorArgumentsOf((type as { base: { name: string } }).base.name)
                    ? type : context.resolveGeneric!(type);
            // (two branches of one type, `ModuleCounters` on both sides, keep it as written: nothing to reconcile)
            const leftSecond = widen(context.getType(expression.second)!)!;
            const leftThird = widen(context.getType(expression.third)!)!;
            const writtenSecond = classNamedBy(leftSecond, leftThird);
            const writtenThird = classNamedBy(leftThird, leftSecond);
            const sameWritten = typesEqual(writtenSecond, writtenThird);
            const secondType = sameWritten ? writtenSecond : widen(resolveBranch(writtenSecond))!;
            const thirdType = sameWritten ? writtenThird : widen(resolveBranch(writtenThird))!;
            // (`a ??= b`, which is `a present ? a : (a = b)`)
            const stored = (expression as { assigns?: boolean }).assigns ? storedValueType(leftSecond, leftThird, false) : undefined;
            if (stored)
            {
                if (arrayElementOf(leftThird))
                    context.setType(expression.third, stored);
                else
                    expression.third = insertImplicitCast(expression.third, leftThird, stored, context) as never;
                expression.second = insertImplicitCast(expression.second, leftSecond, stored, context) as never;
                context.setType(expression, stored);
                return context;
            }
            if (!typesEqual(secondType, thirdType))
            {
                // `c ? 1 : x` with a `number` x is a `number`: taking the literal's type would convert `x` to what holds a `1`
                const literalOf = (literal: Type<any>, other: Type<any>): boolean => literal.kind === 'literal' && other.kind !== 'literal' && typesEqual(literal.parent, other);
                // `c ? [] : xs` is what `xs` is: an empty literal has no element of its own, and a union of two arrays would
                // have its elements read as boxed values where `xs` holds plain ones
                if (isEmptyArray(expression.second) && arrayElementOf(thirdType))
                    context.setType(expression.second, inferredType = thirdType);
                else if (isEmptyArray(expression.third) && arrayElementOf(secondType))
                    context.setType(expression.third, inferredType = secondType);
                else if (literalOf(secondType, thirdType))
                    inferredType = thirdType;
                else if (literalOf(thirdType, secondType))
                    inferredType = secondType;
                // `c ? undefined : x` may be absent: a number or a boolean has no way to say so but the union (the other types
                // are pointers, which can be null)
                else if (isAbsent(secondType) && isPrimitiveValue(thirdType) || isAbsent(thirdType) && isPrimitiveValue(secondType))
                    inferredType = unionOf([secondType, thirdType]);
                // `c ? "a" : "b"` is `"a" | "b"`
                else if (secondType.kind === 'literal' && thirdType.kind === 'literal' && typesEqual(secondType.parent, thirdType.parent))
                    inferredType = unionOf([secondType, thirdType]);
                else if (isAssignableTo(thirdType, secondType))
                    inferredType = unionOf([thirdType, secondType])
                else if (isImplicitlyConvertible(thirdType, secondType))
                    inferredType = secondType;
                else if (isImplicitlyConvertible(secondType, thirdType))
                    inferredType = thirdType;
                else
                    inferredType = unionOf([secondType, thirdType]);
            }
            else
                // if (secondType && thirdType && JSON.stringify(secondType) === JSON.stringify(thirdType))
                // {
                //     inferredType = secondType;
                // }
                // else
                inferredType = secondType ?? thirdType;

            if (inferredType)
            {
                expression.second = insertImplicitCast(
                    expression.second,
                    isEmptyArray(expression.second) && arrayElementOf(thirdType) ? inferredType : secondType,
                    inferredType,
                    context,
                ) as never;
                expression.third = insertImplicitCast(
                    expression.third,
                    isEmptyArray(expression.third) && arrayElementOf(secondType) ? inferredType : thirdType,
                    inferredType,
                    context,
                ) as never;
                context.setType(expression, inferredType);
            }
            return context;
        })
{

}
/** is the node written `[]`? */
function isEmptyArray(node: unknown): boolean
{
    const literal = node as { type?: string; newType?: string; init?: unknown[] };
    return literal.type === ExpressionType.NewExpression && literal.newType === '[' && literal.init?.length === 0;
}

function isAbsent(type: Type<any>): boolean
{
    return type.kind === 'primitive' && (type.name === 'undefined' || type.name === 'null');
}

function isPrimitiveValue(type: Type<any>): boolean
{
    const plain = type.kind === 'literal' ? type.parent : type;
    return plain.kind === 'primitive' && (plain.name === 'number' || plain.name === 'boolean');
}
