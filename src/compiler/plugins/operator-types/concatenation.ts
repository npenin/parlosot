/** `'a' + n` with a number operand: stringified first (`NumberRuntime.toString(n)`); the operand hook of the string `+`. */
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { Located } from '../../../shared/extensions.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { NumberRuntimeMarker, numberRuntimeType } from '../ecmascript-base/number-runtime.js';

/** `stringType`: the type of the text (given by the declaration, which this module does not import) */
export function stringifyNumberOperand(context: TypeInferenceContext<any>, expression: BinaryExpression<ExpressionLite>, stringType: Type<any>): void
{
    const right = widen(context.getType(expression.right));
    if (right?.kind !== 'primitive' || right.name !== 'number')
        return;
    const loc = (expression.right as unknown as Located).loc;
    const marker = { type: ExpressionType.ConstantExpression, value: NumberRuntimeMarker, loc } as unknown as Located & ExpressionLite;
    context.setType(marker, numberRuntimeType as Type<any>);
    const call = {
        type: ExpressionType.CallExpression, source: marker, optional: false, loc,
        method: { type: ExpressionType.ConstantExpression, value: 'toString', loc },
        arguments: [expression.right],
    } as unknown as Located & ExpressionLite;
    context.setType(call, stringType);
    expression.right = call as never;
}
