import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { BinaryExpression } from '../../../../parser/expressions/index.js';
import { AsExpression } from '../../../../parser/plugins/as-operator-plugin.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { widen } from './_narrowing.js';
import { anyType, numberType, unknownType, type Operator, type Type } from './_types.js';

const isNamed = (type: Type<any> | undefined, ...names: string[]): boolean => type?.kind === 'primitive' && names.includes(type.name);

const isNativeInteger = (type: Type<any> | undefined): boolean => type?.kind === 'native' && /^[iu](?:8|16|32|64)$/.test((type.native as { kind?: string }).kind ?? '');

/**
 * `(3 as i32) * x` where `x` is known at run time only: `x` is a number, not an integer, so the other operand is made one too (`infer` types what it is given).
 * An operator that writes its left operand is left alone: what it computes comes here on its own.
 */
export function numbersBesideDynamic(expression: BinaryExpression<ExpressionLite>, operators: readonly Operator<any, ExpressionLite>[], context: TypeInferenceContext<any>, infer: (node: ExpressionLite) => ExpressionLite): void
{
    const left = widen(context.getType(expression.left)), right = widen(context.getType(expression.right));
    const integer = isNativeInteger(left) && isNamed(right, anyType.name, unknownType.name) ? 'left'
        : isNativeInteger(right) && isNamed(left, anyType.name, unknownType.name) ? 'right' : undefined;
    if (!integer || !operators.some(operator => !operator.replace && isNamed(operator.parameters[0]?.type, numberType.name) && isNamed(operator.parameters[1]?.type, numberType.name)))
        return;
    const operand = expression[integer] as ExpressionLite & { loc?: unknown };
    (expression as { left: ExpressionLite; right: ExpressionLite })[integer] = infer(Object.assign(new AsExpression(operand, numberType), { loc: operand.loc }) as unknown as ExpressionLite);
}
