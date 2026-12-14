import { adoptDeclaredTypeArguments } from './_contextual.js';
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
import { applyFacts, factsOf, wrapNarrow, widen, type NarrowingFact } from './_narrowing.js';
import { unionOf } from './_type-match.js';
import { contextualizeLambdas, contextualizeObjectLiteral, insertImplicitCast } from './_implicit-casts.js';
import { NumberRuntimeMarker, numberRuntimeType } from '../../../plugins/ecmascript-base/number-runtime.js';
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
                        if (expression.operator === '=')
                            contextualizeLambdas(expression.right, context.getType(expression.left), context);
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
                        // `if (x === undefined) x = load();`: what was known about `x` no longer holds
                        const assignedName = (expression.left as unknown as { name?: unknown }).name;
                        if (expression.operator === '=' && typeof assignedName === 'string')
                        {
                            const variable = context.lookupVariable(assignedName);
                            if (variable?.declaredType)
                            {
                                context.registerVariable({ name: assignedName, type: variable.declaredType, declaredType: variable.declaredType, mutable: variable.mutable, exported: false });
                                context.setType(expression.left, variable.declaredType);
                            }
                        }
                        if (expression.operator === '=')
                        {
                            adoptDeclaredTypeArguments(context, expression.right, context.getType(expression.left));
                            // `x = { list: [1, "a"] }` with an `any` x: the literal is built holding boxes, like in a declaration.
                            // (the declared type of a variable: `let x: any = null` is narrowed to what was assigned last)
                            const name = (expression.left as unknown as { name?: unknown }).name;
                            const target = typeof name === 'string' ? context.lookupVariable(name)?.type : context.getType(expression.left);
                            if (target?.kind === 'primitive' && (target.name === 'any' || target.name === 'unknown'))
                                contextualizeObjectLiteral(expression.right, target, context);
                            // a literal stored into a native array type (`later = [1, 2]` into a `u32[]`) is built as that type
                            else if ((expression.right as { newType?: string }).newType === '[')
                                contextualizeObjectLiteral(expression.right, context.getType(expression.left) ?? target, context);
                        }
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

                let inferredType = context.findOverloadOf!(expression, operators, [expression.left, expression.right]) as Operator<any, ExpressionLite>;

                inferredType = context.resolveGenericOf!(inferredType, [expression.left, expression.right]);
                // `'a' + n` with a number operand: stringify it first (`NumberRuntime.toString(n)`)
                const leftParam = inferredType.parameters[0]?.type;
                const rightPlain = widen(context.getType(expression.right));
                if (expression.operator === '+' && rightPlain?.kind === 'primitive' && rightPlain.name === 'number'
                    && ((leftParam?.kind === 'primitive' && leftParam.name === 'string') || (leftParam?.kind === 'class' && leftParam.name === 'String')))
                {
                    const rightLoc = (expression.right as unknown as Located).loc;
                    const marker = { type: ExpressionType.ConstantExpression, value: NumberRuntimeMarker, loc: rightLoc } as unknown as Located & ExpressionLite;
                    context.setType(marker, numberRuntimeType as Type<any>);
                    const call = {
                        type: ExpressionType.CallExpression, source: marker, optional: false, loc: rightLoc,
                        method: { type: ExpressionType.ConstantExpression, value: 'toString', loc: rightLoc },
                        arguments: [expression.right],
                    } as unknown as Located & ExpressionLite;
                    context.setType(call, ecmascriptStringType as Type<any>);
                    expression.right = call as never;
                }
                // `a && b` / `a || b` that give the value of an operand: the operands stay what they are. Casting them to the
                // operator's boolean parameters would make the value `true` / `false` (a condition tests the value itself)
                const logical = (expression.operator === '&&' || expression.operator === '||') ? logicalValueType(expression.operator, context.getType(expression.left), context.getType(expression.right)) : undefined;
                if (!logical)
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
                        key => TypeInferenceMemberExpressionWalkerPlugin.lookupKeyType(key, context),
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
                    const replacedArguments = (newExp as { arguments?: unknown[] }).arguments;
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
                    // `x && f(x)` / `x || y` with an operand that is not a boolean: the value of one of the operands (what `x && f(x)` holds when `x` is falsy is its absence)
                    // (an operator declared `resultIsLeft`, `pointer + count`: its result is of the type of its left operand)
                    // `a &&= b` is stored in `a`: a falsy `a` is kept as it is, never turned into the absent value
                    const valueType = (expression.operator === '&&' || expression.operator === '||')
                        ? logical && expression.operator === '&&' && (expression as { assigns?: boolean }).assigns
                            ? unionOf([widen(context.getType(expression.left))!, widen(context.getType(expression.right))!]) : logical
                        : (inferredType as { resultIsLeft?: boolean }).resultIsLeft ? context.getType(expression.left) : undefined;
                    context.setType(expression, wrapNarrow(valueType ?? inferredType.returnType, allFacts) ?? valueType ?? inferredType.returnType);
                }

                return context;
            })
{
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

/** a type that only ever holds `true` / `false` (comparisons, `!x`, the boolean type itself), possibly carrying narrowing facts */
function isBooleanish(type: Type<any> | undefined): boolean
{
    if (!type)
        return true;
    switch (type.kind)
    {
        case 'primitive': return type.name === 'boolean';
        case 'literal': return isBooleanish(type.parent as Type<any>);
        case 'narrow': return isBooleanish(type.of as Type<any>);
        case 'predicate': return true;
        case 'native': return (type.native as { kind?: string }).kind === 'i1';
        default: return false;
    }
}

/**
 * The type of `a && b` / `a || b` when the operands are not booleans: `a && b` is `b` or a falsy `a` (absent), `a || b` is a truthy `a` or `b`.
 * Undefined when both are booleans (the result is then the boolean the operator is declared with).
 */
function logicalValueType(operator: string, left: Type<any> | undefined, right: Type<any> | undefined): Type<any> | undefined
{
    // (`n || 7` is a `number`: a literal operand does not make a union of its own, which no value could be held as)
    const base = (type: Type<any> | undefined): Type<any> | undefined => type?.kind === 'literal' ? type.parent as Type<any>
        : type?.kind === 'union' ? unionOf(type.members.map(member => base(member)!)) : type;
    const leftPlain = base(widen(left)), rightPlain = base(widen(right));
    if (!leftPlain || !rightPlain || isBooleanish(leftPlain) && isBooleanish(rightPlain))
        return undefined;
    const absent = { kind: 'primitive', name: 'undefined', tokenType: 'constant' } as Type<any>;
    const present = (type: Type<any>): Type<any> => type.kind === 'union'
        ? unionOf(type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))))
        : type;
    return operator === '&&' ? unionOf([rightPlain, absent]) : unionOf([present(leftPlain), rightPlain]);
}
