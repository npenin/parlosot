import { CallExpression, ConstantExpression } from '../../../parser/expressions/index.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { templateOf } from '../../runtime-classes.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { anyType, CollectionIteratorClassType, MapClassType, nullType, numberType, SetClassType, undefinedType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { iterationCall } from './any-iteration-type.js';
import { hasRuntimeWalk } from './any-spread.js';
import { compilerCall, type InferNode } from './written-calls.js';

/** the method that gives the iterator of a collection, by its class ('' for an iterator itself) */
const iteratorMethods: Record<string, string> = { [MapClassType.name]: 'entries', [SetClassType.name]: 'values', [CollectionIteratorClassType.name]: '' };

const properties = (CollectionIteratorClassType.instanceType as unknown as { properties: Map<PropertyKey, unknown> }).properties;
properties.set('__take', { ...(properties.get('__iterator') as object), type: { ...(properties.get('__iterator') as { type: object }).type, parameters: [{ name: 'count', type: numberType, optional: false, rest: false }] } });

/** the method that gives the iterator of a value of `type`, '' when it is one; undefined when `type` is no collection */
export function iteratorMethodOf(type: Type<any> | undefined): string | undefined
{
    const present = type?.kind === 'union' ? type.members.filter(member => !(member.kind === 'primitive' && (member.name === undefinedType.name || member.name === nullType.name))) : [type];
    const held = present.length === 1 ? present[0] : undefined;
    return iteratorMethods[templateOf(held?.kind === 'class' ? held.name : held?.kind === 'typeRef' ? held.base?.kind === 'class' ? held.base.name : held.name : undefined)];
}

/**
 * `initializer`, of which an array pattern takes the first `count` elements (-1: all), as a value that can be read by index: a collection or an
 * iterator of one gives them in an array, and the runtime looks at what only the value tells.
 */
export function asIndexed(initializer: ExpressionLite, type: Type<any> | undefined, count: number, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite
{
    const loc = (initializer as { loc?: unknown }).loc;
    if (type?.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name) && hasRuntimeWalk(context))
    {
        const call = infer(iterationCall('indexed', initializer, loc, count) as ExpressionLite);
        context.setType(call, anyType);
        return call;
    }
    const method = iteratorMethodOf(type);
    if (method === undefined)
        return initializer;
    const call = (source: ExpressionLite, name: string, parameters: ExpressionLite[]): ExpressionLite =>
        compilerCall(Object.assign(new CallExpression(source as never, Object.assign(new ConstantExpression(name), { loc }) as never, parameters as never, false), { loc })) as unknown as ExpressionLite;
    const iterator = method ? call(initializer, method, []) : initializer;
    return infer(call(iterator, '__take', [Object.assign(new ConstantExpression(count), { loc }) as unknown as ExpressionLite]));
}
