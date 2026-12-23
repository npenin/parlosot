/** Remembers what an expression gives by itself, for one stored where an object type is declared: that type is then written over its own. */
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Type } from './_types.js';

/** (beside the nodes, as a walk over them follows everything they have) */
const ownTypes = new WeakMap<object, Type<any>>();

/** notes the type `expression` was inferred with; the first one is its own */
export function rememberOwnType(expression: ExpressionLite, type: Type<any> | undefined): void
{
    if (type && !ownTypes.has(expression))
        ownTypes.set(expression, type);
}

export function ownTypeOf(expression: object): Type<any> | undefined
{
    return ownTypes.get(expression);
}
