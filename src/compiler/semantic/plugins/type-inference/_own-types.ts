/** The two types of an expression stored where an object type is declared: what it gives by itself, which is then written over, and that object type. */
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { formatType } from './_type-match.js';
import type { Type } from './_types.js';

/** (beside the nodes, as a walk over them follows everything they have) */
const ownTypes = new WeakMap<object, Type<any>>();
const heldTypes = new WeakMap<object, Type<any>>();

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

/** notes the object type `expression` is stored as */
export function rememberHeldType(expression: ExpressionLite, type: Type<any>): void
{
    heldTypes.set(expression, type);
}

/** the object type `expression` is stored as, as an error message names it (written out only then: for the types of a compiler it can take a megabyte) */
export function heldTypeName(expression: object): string
{
    const type = heldTypes.get(expression);
    // (`~` marks a reference by name)
    return type ? formatType(type).replace(/~/g, '') : '{ .. }';
}
