import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { ArrayClassType, anyType, arrayElementOf, stringType, StringClassType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { arrayLayoutOf } from '../../semantic/plugins/type-inference/_implicit-casts.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { runtimeModulePath } from '../../runtime-classes.js';
import { isRuntimeSource } from '../../../shared/source-root.js';
import { iterationCall } from './any-iteration-type.js';

/** whether the elements are read as they are: an array (also `T[] | undefined`), or a tuple */
function isArray(type: Type<any>, context: TypeInferenceContext<any>): boolean
{
    if (type.kind === 'union')
        return type.members.some(member => isArray(member, context));
    return type.kind === 'tuple' || !!arrayElementOf(type) && !arrayLayoutOf(type, context)?.raw;
}

/** a string, also one declared so, which is the class */
export function isString(type: Type<any> | undefined): boolean
{
    return type?.kind === 'primitive' && type.name === stringType.name || type?.kind === 'literal' && typeof type.value === 'string' || type?.kind === 'class' && type.name === StringClassType.name
        || type?.kind === 'typeRef' && (type.name === stringType.name || type.base?.kind === 'class' && type.base.name === StringClassType.name);
}

/** whether code of this file can have the runtime walk a value (any-iteration.tsn): a target without this runtime iterates it itself, and the runtime does not use it for its own work */
export function hasRuntimeWalk(context: TypeInferenceContext<any>): boolean
{
    return !!runtimeModulePath('AnyIteration')
        && !isRuntimeSource((context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName ?? '');
}

/**
 * `...x` in an array or a call, where only the value says what it iterates over, or where it is a string: the runtime walks it into an array
 * (any-iteration.tsn). `undefined` when `x` is spread as it is.
 */
export function spreadAsArray(spread: ExpressionLite, type: Type<any> | undefined, context: TypeInferenceContext<any>, infer: (node: ExpressionLite) => ExpressionLite): ExpressionLite | undefined
{
    const isText = isString(type);
    // (in plain JavaScript also what is known to be no array: a collection, a typed array, a generator)
    const isDynamic = type?.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name) || !!type && isJavaScriptModule(context) && !isArray(type, context);
    if (!isText && !isDynamic || !hasRuntimeWalk(context))
        return undefined;
    const call = infer(iterationCall('elements', spread, (spread as { loc?: unknown }).loc) as ExpressionLite);
    context.setType(call, { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [isText ? stringType : anyType] } as Type<any>);
    return call;
}
