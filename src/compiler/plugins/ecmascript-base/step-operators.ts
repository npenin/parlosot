import { heldReference } from '../../../parser/expressions/held-reference-expression.js';
import type { AssignmentExpression } from '../../../parser/expressions/assignment-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { ConstantExpression, ExpressionType, type BinaryExpression, type UnaryExpression } from '../../../parser/expressions/index.js';
import type { Located } from '../../../shared/extensions.js';
import { anyType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';

const isDynamic = (type: Type<any> | undefined): boolean => type?.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name);

/**
 * The `replace` hook of `x++`, `++x` (`step` 1), `x--` and `--x` (-1): `x = x + 1`, whose value is the one before for `postfix`.
 * A value known at run time only is a number here, whatever it is: `x = x - -1`, as `+` would join texts.
 */
export function stepBy(step: 1 | -1, postfix: boolean)
{
    return (context: unknown, argument: Located & ExpressionLite): Located & ExpressionLite =>
    {
        const { operand, loc: { end } } = argument as Located & UnaryExpression;
        const loc = { start: end, end: { ...end, column: end.column + 2 } };
        const dynamic = isDynamic((context as { getType(node: unknown): Type<any> | undefined }).getType(operand));
        const adds = step === 1 && !dynamic;
        return heldReference(operand, {
            type: ExpressionType.AssignmentExpression,
            ...(postfix ? { postfix } : {}),
            // (typed as the expression it is: what an operator on an `any` gives is not what the operand's overload says)
            ...(dynamic ? { computes: true } : {}),
            left: operand,
            right: {
                type: ExpressionType.BinaryExpression,
                operator: adds ? '+' : '-',
                left: operand,
                right: new ConstantExpression(adds ? 1 : -step),
                steps: true,
                loc,
            } as unknown as Located & BinaryExpression<ExpressionLite>,
            loc,
        } as unknown as Located & AssignmentExpression<ExpressionLite>);
    };
}
