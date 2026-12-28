/**
 * The type of `a && b` / `a || b`: what `resultType` of their declarations gives. Booleans give the boolean the operator is
 * declared with; anything else gives the value of an operand.
 */
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { undefinedType, voidType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { storedValueType } from '../../semantic/plugins/type-inference/_stored-value.js';
import { unionOf } from '../../semantic/plugins/type-inference/_type-match.js';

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

/** (`n || 7` is a `number`: a literal operand does not make a union of its own, which no value could be held as) */
function base(type: Type<any> | undefined): Type<any> | undefined
{
    return type?.kind === 'literal' ? type.parent as Type<any>
        : type?.kind === 'union' ? unionOf(type.members.map(member => base(member)!)) : type;
}

/** (a call that gives nothing gives `undefined`) */
function given(type: Type<any> | undefined): Type<any> | undefined
{
    return type?.kind === 'primitive' && type.name === voidType.name ? undefinedType : type;
}

/** the operand types as they are held, undefined when both are booleans */
function valueOperands(context: TypeInferenceContext<any>, expression: BinaryExpression<ExpressionLite>): { left: Type<any>; right: Type<any> } | undefined
{
    const left = given(base(widen(context.getType(expression.left)))), right = given(base(widen(context.getType(expression.right))));
    if (!left || !right || isBooleanish(left) && isBooleanish(right))
        return undefined;
    return { left, right };
}

/** `a && b` is `b`, or a falsy `a` (absent); `a &&= b` is stored in `a`, which keeps a falsy value as it is */
export function logicalAndType(context: TypeInferenceContext<any>, expression: BinaryExpression<ExpressionLite>): Type<any> | undefined
{
    const operands = valueOperands(context, expression);
    if (!operands)
        return undefined;
    if ((expression as { assigns?: boolean }).assigns)
        return storedValueType(widen(context.getType(expression.left)), widen(context.getType(expression.right)), true)
            ?? unionOf([widen(context.getType(expression.left))!, widen(context.getType(expression.right))!]);
    // (nothing but `undefined` after a truthy `a`: what there is to hold is the falsy one)
    const { left, right } = operands;
    return unionOf([right.kind === 'primitive' && right.name === undefinedType.name ? left : right, undefinedType]);
}

/** `a || b` is a truthy `a`, or `b` */
export function logicalOrType(context: TypeInferenceContext<any>, expression: BinaryExpression<ExpressionLite>): Type<any> | undefined
{
    const operands = valueOperands(context, expression);
    if (!operands)
        return undefined;
    const stored = (expression as { assigns?: boolean }).assigns ? storedValueType(widen(context.getType(expression.left)), widen(context.getType(expression.right)), false) : undefined;
    if (stored)
        return stored;
    const left = operands.left;
    const present = left.kind === 'union'
        ? unionOf(left.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))))
        : left;
    return unionOf([present, operands.right]);
}
