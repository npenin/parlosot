import { numbersBesideDynamic } from './_dynamic-operands.js';
import { isHeldReference } from '../../../../parser/expressions/held-reference-expression.js';
import { TypeInferenceMemberExpressionWalkerPlugin } from './member.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { BinaryExpression } from '../../../../parser/expressions/binary-expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Operator, Type } from './_types.js';
import { narrowKeyOf } from '../../../plugins/serialize/index.js';

/** the narrowing key of an operand; `typeof x` is `typeof:` + the key of `x` (compared with a string literal it narrows `x`) */
function narrowKeyOfOperand(operand: ExpressionLite): string | undefined
{
    const unary = operand as ExpressionLite & { operator?: string; operand?: ExpressionLite };
    if (unary.type === ExpressionType.UnaryExpression && unary.operator === 'typeof' && unary.operand)
    {
        const inner = narrowKeyOf(unary.operand);
        return inner ? `typeof:${inner}` : undefined;
    }
    return narrowKeyOf(operand);
}
import { resolveDeclared, resolveNamed } from './interface.js';
import { resolveTypeQuery } from './member.js';
import { applyFacts, factsOf, wrapNarrow, widen, type NarrowingFact } from './_narrowing.js';
import { unionOf } from './_type-match.js';
import { contextualizeObjectLiteral, insertImplicitCast } from './_implicit-casts.js';
import { ECMAScriptStringMarker, ecmascriptStringType } from '../../../plugins/ecmascript-base/string.operators.js';

export class TypeInferenceBinaryExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & BinaryExpression<Located & ExpressionLite>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>
        ('inferType',
            function (expression: LocatedASTNode): expression is Located & BinaryExpression<Located & ExpressionLite>
            {
                return 'type' in expression && expression.type === ExpressionType.BinaryExpression;
            },
            function (
                expression: Located & (BinaryExpression<Located & ExpressionLite>) & { overloads?: Operator<any, ExpressionLite>[] },
                context: TypeInferenceContext<any>,
                walker: TypeInferenceAnalyzer<any>
            ): PipelineRunResult<LocatedASTNode>
            {
                let left = walker.inferType(expression.left, context, walker);
                augmentResults(context, left);
                if (left.success && left.output)
                    expression.left = left.output as Located & ExpressionLite;

                const leftType = context.getType(expression.left);
                const leftFacts = factsOf(leftType);

                // Single lookup, reused for both the shortCircuit check and
                // the overload resolution below — expression.overloads (when
                // set) doesn't change between the two, and neither does
                // context.operators.getAllForSymbol for a fixed symbol.
                const operators = expression.overloads ?? context.operators.getAllForSymbol(expression.operator);

                const shortCircuit = operators.find(
                    (op): op is Operator<any, ExpressionLite> & { type: 'infix'; shortCircuit: 'whenTrue' | 'whenFalse' } =>
                        op.type === 'infix' && (op.shortCircuit === 'whenTrue' || op.shortCircuit === 'whenFalse')
                )?.shortCircuit;

                let rightFacts: NarrowingFact<any>[] = [];

                if (operators.length && operators.every(op => op.type === 'infix' && !op.commutative && op.parameters[1]?.parsingMode === 'type'))
                {
                    // `x as typeof a.b`: the type of that value
                    const queried = resolveTypeQuery(expression.right, context);
                    if (queried)
                        expression.right = Object.assign({}, queried, { loc: (expression.right as Located).loc }) as unknown as Located & ExpressionLite;
                    context.setType(expression.right, expression.right as unknown as Type<any>);
                    // `{ .. } as T` / `{ .. } satisfies T`: the literal keeps the representations T declares for its properties
                    if (expression.operator === 'as' || expression.operator === 'satisfies')
                        contextualizeObjectLiteral(expression.left, expression.right as unknown as Type<any>, context);
                }
                else
                {
                    const scopeNode = expression.right;
                    if (shortCircuit && leftFacts.length)
                        applyFacts(context, scopeNode, leftFacts, shortCircuit);
                    try
                    {
                        operators.find(op => op.beforeRight)?.beforeRight!(context, expression);
                        let right = walker.inferType(expression.right, context, walker);
                        augmentResults(context, right);
                        if (right.success && right.output)
                            expression.right = right.output as Located & ExpressionLite;

                        rightFacts = factsOf(context.getType(expression.right));
                        // `cache = new Map()`, `seen ??= new Set()`: the variable's declared type arguments
                        if ((expression.right as { type?: string }).type === ExpressionType.Instantiate)
                        {
                            const assigned = (expression.left as unknown as { name?: unknown }).name;
                            contextualizeObjectLiteral(expression.right, typeof assigned === 'string' ? context.lookupVariable(assigned)?.type : context.getType(expression.left), context);
                        }
                        operators.find(op => op.afterRight)?.afterRight!(context, expression);
                    }
                    finally
                    {
                        if (shortCircuit && leftFacts.length)
                            context.exitScope(scopeNode);
                    }
                }

                if (!context.success)
                    return context;

                // const operators = expression.overloads ?? context.operators.getAllForSymbol(expression.operator);
                if (!operators.length)
                    return context.reportRecoverableError(`The operator ${expression.operator} is not defined`);

                numbersBesideDynamic(expression, operators as Operator<any, ExpressionLite>[], context, node =>
                {
                    const result = walker.inferType(node as unknown as LocatedASTNode, context, walker);
                    return (result.output ?? node) as ExpressionLite;
                });
                let inferredType = context.findOverloadOf!(expression, operators, [expression.left, expression.right]) as Operator<any, ExpressionLite>;

                inferredType = context.resolveGenericOf!(inferredType, [expression.left, expression.right]);
                inferredType.convertOperands?.(context, expression);
                // (`a && b` of values is one of them: casting the operands to boolean parameters would make it `true` / `false`)
                const ownResult = inferredType.resultType?.(context, expression);
                if (!ownResult)
                {
                    expression.left = insertImplicitCast(
                        expression.left,
                        context.getType(expression.left),
                        inferredType.parameters[0]?.type,
                        context,
                    ) as never;
                    expression.right = insertImplicitCast(
                        expression.right,
                        context.getType(expression.right),
                        inferredType.parameters[1]?.type,
                        context,
                    ) as never;
                }

                let ownFacts: NarrowingFact<any>[] = [];
                if (inferredType.narrow)
                {
                    const leftKey = narrowKeyOfOperand(expression.left);
                    const rightKey = narrowKeyOfOperand(expression.right);
                    const narrowHook = inferredType.narrow as unknown as (leftType: Type<any>, rightType: Type<any> | undefined, leftKey: PropertyKey | undefined, rightKey: PropertyKey | undefined,
                        lookup: (key: string) => Type<any> | undefined, resolve: (t: Type<any>) => Type<any> | undefined) => Type<any> | undefined;
                    const ownNarrowType = narrowHook(
                        widen(leftType)!,
                        widen(context.getType(expression.right)),
                        leftKey, rightKey,
                        // (`typeof param.name`: where the key cannot be followed member by member, the operand just typed says what it is)
                        key => TypeInferenceMemberExpressionWalkerPlugin.lookupKeyType(key, context)
                            ?? typeofOperandType(expression.left, leftKey, key, context) ?? typeofOperandType(expression.right, rightKey, key, context),
                        t => resolveDeclared(context, t),
                    );
                    ownFacts = factsOf(ownNarrowType);
                }

                const allFacts = [...combineShortCircuitFacts(leftFacts, rightFacts, shortCircuit, key => TypeInferenceMemberExpressionWalkerPlugin.lookupKeyType(key, context)), ...ownFacts];

                if (inferredType.replace)
                {
                    const replaceHook = inferredType.replace as unknown as (context: unknown, left: unknown, right: unknown) => unknown;
                    const rewritten = replaceHook(context, expression.left, expression.right) as LocatedASTNode;
                    // a compound assignment holds its target around what it does: that is what is typed
                    const held = isHeldReference(rewritten) ? rewritten : undefined;
                    const newExp = held ? held.body as unknown as LocatedASTNode : rewritten;
                    // an operand the operator wrapped in a conversion (`"x" + 1` -> `concat("x", String(1))`) is typed like any call
                    // (`a op= b` with an operator that rewrites itself: they are in what is assigned, `a = concat(a, String(b))`)
                    const applied = held && (newExp as { type?: unknown }).type === ExpressionType.AssignmentExpression ? (newExp as unknown as { right: LocatedASTNode }).right : newExp;
                    const replacedArguments = (applied as { arguments?: unknown[] }).arguments;
                    // (`1 + "x"` -> `concat(String(1), "x")`: the left one too)
                    const operands: unknown[] = [expression.left, expression.right];
                    for (let index = 0; index < 2; index++)
                    {
                        const operand = operands[index];
                        if (replacedArguments && replacedArguments[index] && replacedArguments[index] !== operand)
                        {
                            const converted = walker.inferType(replacedArguments[index] as LocatedASTNode, context, walker);
                            augmentResults(context, converted);
                            replacedArguments[index] = converted.output ?? replacedArguments[index];
                        }
                    }
                    // `a ||= b` hands back `a || (a = b)`, `a ??= b` what `??` makes of it: typed like the expression it is
                    if ((newExp as { assigns?: boolean }).assigns)
                    {
                        const walked = walker.inferType(newExp, context, walker);
                        augmentResults(context, walked);
                        const body = walked.success && walked.output ? walked.output : newExp;
                        if (!held)
                            return context.pass(body);
                        held.body = body as unknown as ExpressionLite;
                        context.setType(rewritten, context.getType(body as never)!);
                        return context.pass(rewritten);
                    }
                    // `a op= b` with a value only known at run time: `a op b` is typed like the expression it is in `a = a op b`
                    if ((newExp as { computes?: boolean }).computes
                        && [expression.left, expression.right].some(operand => isDynamic(context.getType(operand))))
                    {
                        const assignment = newExp as unknown as { right: LocatedASTNode };
                        const walked = walker.inferType(assignment.right, context, walker);
                        augmentResults(context, walked);
                        if (!context.success)
                            return context;
                        assignment.right = walked.output ?? assignment.right;
                        const computed = context.getType(assignment.right as never);
                        if (computed)
                            context.setType(newExp, computed);
                    }
                    if (!context.getType(newExp))
                        context.setType(newExp, wrapNarrow(inferredType.returnType ?? inferredType, allFacts) ?? inferredType.returnType);
                    // the receiver of a synthesized `ECMAScriptString.concat(a, b)` is typed with it (the call is not always walked again)
                    const receiver = (newExp as { source?: { value?: unknown } }).source;
                    if (receiver && receiver.value === ECMAScriptStringMarker && !context.getType(receiver as never))
                        context.setType(receiver as never, ecmascriptStringType as Type<any>);
                    // a tree walked again by another inference context types this call from here
                    (newExp as { synthesizedType?: unknown }).synthesizedType = context.getType(newExp);
                    if (held)
                        context.setType(rewritten, context.getType(newExp)!);
                    return context.pass(rewritten);
                }
                else
                {
                    // (`resultIsLeft`, `pointer + count`: the result is of the type of the left operand)
                    const valueType = ownResult ?? ((inferredType as { resultIsLeft?: boolean }).resultIsLeft ? context.getType(expression.left) : undefined);
                    context.setType(expression, wrapNarrow(valueType ?? inferredType.returnType, allFacts) ?? valueType ?? inferredType.returnType);
                }

                return context;
            })
{
}

function isDynamic(type: Type<any> | undefined): boolean
{
    return type?.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
}

/**
 * Facts of `a && b` / `a || b`. `b` was inferred under the facts of `a`, so on the side where both ran
 * (true for `&&`, false for `||`) the right fact is the narrower one. On the other side either operand may
 * have decided the result: a key both operands narrow is the UNION of their narrowed types (`t.kind === 'p' || t.kind === 'c'`
 * makes `t` a `P | C`); a key only one narrows is not narrowed there (its declared type).
 */
function combineShortCircuitFacts(left: NarrowingFact<any>[], right: NarrowingFact<any>[], shortCircuit: 'whenTrue' | 'whenFalse' | undefined,
    declared: (key: string) => Type<any> | undefined): NarrowingFact<any>[]
{
    // (an operand without facts narrows nothing: the keys of the other one are not narrowed on the side where either decided the result)
    if (!shortCircuit)
    {
        const everything: NarrowingFact<any>[] = [];
        for (const fact of left)
            everything.push(fact);
        for (const fact of right)
            everything.push(fact);
        return everything;
    }
    const both = shortCircuit;                                  // side where both operands ran
    const either: 'whenTrue' | 'whenFalse' = both === 'whenTrue' ? 'whenFalse' : 'whenTrue';
    const result = new Map<PropertyKey, NarrowingFact<any>>();
    const rightByKey = new Map<PropertyKey, NarrowingFact<any>>();
    for (const fact of right)
        rightByKey.set(fact.key, fact);
    for (const fact of left)
    {
        const other = rightByKey.get(fact.key);
        if (!other)
        {
            const declaredType = typeof fact.key === 'string' ? declared(fact.key) : undefined;
            result.set(fact.key, declaredType ? withSide(fact, either, declaredType) : fact);
            continue;
        }
        result.set(fact.key, withSide(other, either, unionOf([sideOf(fact, either), sideOf(other, either)])));
    }
    for (const fact of right)
        if (!result.has(fact.key))
        {
            const declaredType = typeof fact.key === 'string' ? declared(fact.key) : undefined;
            result.set(fact.key, declaredType ? withSide(fact, either, declaredType) : fact);
        }
    return result.values() as unknown as NarrowingFact<any>[];
}

/** a copy of the fact with one side replaced (no computed property keys in the natively compiled dialect) */
function withSide(fact: NarrowingFact<any>, side: 'whenTrue' | 'whenFalse', type: Type<any>): NarrowingFact<any>
{
    const copy = { ...fact } as NarrowingFact<any>;
    if (side === 'whenTrue')
        copy.whenTrue = type;
    else
        copy.whenFalse = type;
    return copy;
}

function sideOf(fact: NarrowingFact<any>, side: 'whenTrue' | 'whenFalse'): Type<any>
{
    return (side === 'whenTrue' ? fact.whenTrue : fact.whenFalse) as Type<any>;
}

/** the type of `x` in the operand `typeof x`, when that operand is the one `key` names */
function typeofOperandType(side: unknown, sideKey: PropertyKey | undefined, key: string, context: TypeInferenceContext<any>): Type<any> | undefined
{
    const operand = (side as { operand?: ExpressionLite }).operand;
    return sideKey === `typeof:${key}` && operand ? context.getType(operand) : undefined;
}
