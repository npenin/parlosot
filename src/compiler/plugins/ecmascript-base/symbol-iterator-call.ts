import { CallExpression, ConstantExpression, BinaryExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { templateOf } from '../../runtime-classes.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { anyType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { iteratorMethodOf } from './pattern-source.js';
import { seesReplacedIterators, type InferNode } from './written-calls.js';

/** what is read of a call */
interface ComputedCall
{
    source?: unknown;
    method: unknown;
    arguments: readonly unknown[];
    loc?: unknown;
}

/** whether `node` is `Symbol.iterator`, of the global `Symbol` */
function namesIterator(node: unknown, context: TypeInferenceContext<any>): boolean
{
    const read = node as { type?: string; source?: { type?: string; name?: unknown }; member?: { value?: unknown } } | undefined;
    return read?.type === ExpressionType.MemberExpression && read.source?.type === ExpressionType.ParameterExpression && read.source.name === 'Symbol'
        && read.member?.value === 'iterator' && context.lookupVariable('Symbol')?.type.kind !== 'object';
}

/**
 * `x[Symbol.iterator]()` on a `Map`, a `Set`, an iterator of one, or an `any`: the call of the method that is there, inferred. `undefined` for any other call.
 * Where the program may replace that method, the value is asked for it when the program runs.
 */
function symbolIteratorCall(call: ComputedCall, receiver: Type<any> | undefined, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite | undefined
{
    if (call.arguments.length || !receiver || !namesIterator(call.method, context))
        return undefined;
    const loc = call.loc;
    const isUntyped = receiver.kind === 'primitive' && (receiver.name === anyType.name || receiver.name === unknownType.name);
    const method = isUntyped ? undefined : iteratorMethodOf(receiver);
    if (method === undefined && !isUntyped)
        return undefined;
    const source = call.source as ExpressionLite;
    const callOf = (value: unknown, name: string): ExpressionLite =>
        Object.assign(new CallExpression(value as never, Object.assign(new ConstantExpression(name), { loc }) as never, [], false), { loc }) as unknown as ExpressionLite;
    if (isUntyped)
        return infer(callOf(source, '__iterator'));
    if (seesReplacedIterators(context))
        return infer(callOf(Object.assign(new BinaryExpression(source, 'as', anyType as unknown as ExpressionLite), { loc }), '__iterator'));
    // (an iterator gives itself)
    return method ? infer(callOf(source, method)) : source;
}

/** `call`, whose method is a name computed at run time, inferred: what it gives is unknown, unless the name says which method that is */
export function computedCall(call: ExpressionLite & ComputedCall, receiver: Type<any> | undefined, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite
{
    const known = symbolIteratorCall(call, receiver, context, infer);
    if (known)
        return known;
    context.setType(call, unknownType);
    return call;
}
