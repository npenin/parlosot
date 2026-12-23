import type { TypeInferenceContext } from '../type-inference.js';
import { arrayLayoutOf } from './_implicit-casts.js';
import { typesEqual } from './_type-match.js';
import type { Type } from './_types.js';

/**
 * Whether a rest parameter of type `rest` is declared as one element of the array the method is called on, not as the array of them all:
 * `push(...items: T)`. On a `Shape[][]` that is a `Shape[]`, which must not be taken for the array of the arguments.
 */
export function restIsElement(rest: Type<any>, receiver: unknown, context: TypeInferenceContext<any>): boolean
{
    const element = receiver ? arrayLayoutOf(context.getType(receiver as never) as never, context)?.element as Type<any> | undefined : undefined;
    return !!element && typesEqual(rest, element);
}
