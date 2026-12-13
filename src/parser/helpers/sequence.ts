/**
 * The comma operator: `(a, b)` evaluates `a`, drops its value, then gives `b`. There is no sequence node; it is written
 * with nodes every phase knows: `typeof void a === "undefined" ? b : b` (the test is always true, `a` is evaluated once, then `b`).
 * A comma is the operator only where a list cannot be meant: inside parentheses, in an expression statement and in
 * the update clause of `for` (argument lists, array elements and parameters keep their own commas).
 */
import { BinaryExpression } from '../expressions/binary-expression.js';
import type { ExpressionLite } from '../expressions/expression.js';
import { ExpressionType } from '../expressions/expression-type.js';
import { ConstantExpression } from '../expressions/constant-expression.js';
import { UnaryExpression } from '../expressions/unary-expression.js';
import type { Located } from '../../shared/extensions.js';

export function sequenceOf(expressions: (Located & ExpressionLite)[]): Located & ExpressionLite
{
    let result = expressions[expressions.length - 1]!;
    for (let i = expressions.length - 2; i >= 0; i--)
    {
        const dropped = expressions[i]!;
        const loc = { start: dropped.loc.start, end: result.loc.end };
        const voided = Object.assign(new UnaryExpression(dropped, 'void' as never), { loc: dropped.loc });
        const named = Object.assign(new UnaryExpression(voided, 'typeof' as never), { loc: dropped.loc });
        const test = Object.assign(new BinaryExpression<ExpressionLite>(named, '===', Object.assign(new ConstantExpression('undefined'), { loc: dropped.loc })), { loc: dropped.loc });
        result = { type: ExpressionType.TernaryExpression, operator: '?:', first: test, second: result, third: result, loc } as unknown as Located & ExpressionLite;
    }
    return result;
}
