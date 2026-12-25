import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { ArrayClassType, anyType, stringType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { runtimeModulePath } from '../../runtime-classes.js';
import { isRuntimeSource } from '../../../shared/source-root.js';
import { iterationCall } from './any-iteration-type.js';

/**
 * `...x` in an array or a call, where only the value says what it iterates over, or where it is a string: the runtime walks it into an array
 * (any-iteration.tsn). `undefined` when `x` is spread as it is.
 */
export function spreadAsArray(spread: ExpressionLite, type: Type<any> | undefined, context: TypeInferenceContext<any>, infer: (node: ExpressionLite) => ExpressionLite): ExpressionLite | undefined
{
    const isText = type?.kind === 'primitive' && type.name === stringType.name || type?.kind === 'literal' && typeof type.value === 'string';
    const isDynamic = type?.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name);
    // (a target without this runtime spreads it itself)
    if (!isText && !isDynamic || !runtimeModulePath('AnyIteration')
        || isRuntimeSource((context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName ?? ''))
        return undefined;
    const call = infer(iterationCall('elements', spread, (spread as { loc?: unknown }).loc) as ExpressionLite);
    context.setType(call, { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [isText ? stringType : anyType] } as Type<any>);
    return call;
}
