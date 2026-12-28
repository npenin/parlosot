import { CallExpression, ConstantExpression, type ParameterExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { Located } from '../../../shared/extensions.js';
import { templateOf } from '../../runtime-classes.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { anyType, ArrayClassType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { replacedIterationCall } from './replaced-iteration-type.js';
import { compilerCall, seesReplacedIterators, type InferNode } from './written-calls.js';
import { asIterated, isIterated } from './written-iteration.js';

/**
 * `Array.from(x)` / `Array.from(x, fn)`: a copy of the array, the values of a Set, the entries of a Map (optionally mapped), or what the program made the
 * prototype of `x` give. `undefined` when `expression` is another call.
 */
export function arrayFrom(expression: Located & CallExpression<any, any>, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite | undefined
{
    const source = expression.source as unknown as ExpressionLite | undefined;
    if (source?.type !== ExpressionType.ParameterExpression || (source as ParameterExpression<any>).name !== 'Array'
        || (expression.method as { value?: unknown }).value !== 'from' || expression.arguments.length < 1 || expression.arguments.length > 2)
        return undefined;
    const loc = expression.loc;
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const iterable = infer(expression.arguments[0] as unknown as ExpressionLite);
    const given = context.getType(iterable);
    const type = given ? widen(given) as Type<any> : undefined;
    const mapped = (copy: ExpressionLite) => expression.arguments.length === 1 ? copy
        : at(new CallExpression(copy as never, at(new ConstantExpression('map')) as never, [expression.arguments[1]!] as never, false)) as unknown as ExpressionLite;
    const isDynamic = type?.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name);
    if (type && seesReplacedIterators(context) && (isDynamic || isIterated(type, context) && isJavaScriptModule(context)))
    {
        const copy = infer(replacedIterationCall('copy', iterable, undefined, loc) as ExpressionLite);
        context.setType(copy, { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [anyType] } as Type<any>);
        return inferMapped(copy, mapped(copy), infer);
    }
    const collectionName = templateOf(type?.kind === 'class' ? type.name
        : type?.kind === 'typeRef' ? (type.base?.kind === 'class' ? type.base.name : type.name) : '');
    // a `Map`, a `Set` or one of their iterators hands out an array through `[Symbol.iterator]()`
    const copyMethod = collectionName === 'Map' || collectionName === 'Set' || collectionName === 'CollectionIterator' ? '__iterator' : 'slice';
    const copy = Object.assign(compilerCall(at(new CallExpression(iterable as never, at(new ConstantExpression(copyMethod)) as never, [], false))), { sourceInferred: true }) as unknown as ExpressionLite;
    if (!isIterated(type, context))
        return infer(mapped(copy));
    const iterated = asIterated(infer(copy), iterable, type, -1, context, infer);
    return inferMapped(iterated, mapped(iterated), infer);
}

/** `mapped`, inferred when it is more than `copy`, which was */
function inferMapped(copy: ExpressionLite, mapped: ExpressionLite, infer: InferNode): ExpressionLite
{
    return mapped === copy ? copy : infer(Object.assign(compilerCall(mapped), { sourceInferred: true }));
}
