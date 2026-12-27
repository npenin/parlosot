import { ParameterExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { Located } from '../../../shared/extensions.js';
import { numberType } from '../../semantic/plugins/type-inference/_types.js';
import { ECMAScriptStringMarker } from './string.operators.js';

/** the comparator of `sort()` without argument */
export function textComparator(loc: Located['loc']): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const text = (name: string) => at({ type: ExpressionType.CallExpression, arguments: [at(new ParameterExpression(name))], optional: false, method: at(new ParameterExpression('String')) });
    const receiver = at({ type: ExpressionType.ConstantExpression, value: ECMAScriptStringMarker });
    // typed like the calls operators synthesize (`synthesizedType`, call.ts)
    const compare = at({
        type: ExpressionType.CallExpression, arguments: [text('$x'), text('$y')], optional: false, synthesizedType: numberType,
        source: receiver,
        method: at({ type: ExpressionType.ConstantExpression, value: 'compare' }),
    });
    return at({
        type: 'function-declaration',
        name: `anonymous<${crypto.randomUUID()}>`,
        isAsync: false,
        parameters: ['$x', '$y'].map(name => ({ name, optional: false, rest: false, declaredType: undefined, loc })),
        returnType: undefined,
        body: at({ statementKind: 'block', statements: [at({ statementKind: 'return', value: compare })] }),
        exported: false,
    });
}
