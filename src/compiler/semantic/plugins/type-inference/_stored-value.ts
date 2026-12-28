/**
 * The type of `a ??= b`, `a ||= b` and `a &&= b`: what `b` gives is stored in `a`, so the value is of the type of `a`, whichever operand it
 * comes from. An array literal is an array of what `a` holds.
 */
import { isAssignableTo, unionOf } from './_type-match.js';
import { arrayElementOf, nullType, undefinedType, type Type } from './_types.js';

function isAbsent(type: Type<any>): boolean
{
    return type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);
}

/** whether a value of `type` may be `undefined` or `null` */
function mayBeAbsent(type: Type<any>): boolean
{
    return isAbsent(type) || type.kind === 'union' && type.members.some(mayBeAbsent);
}

/**
 * The type of the value, where what is stored (of type `value`) fits `target`, the type of `a`; undefined where it does not: the operands
 * say what the result is. `keepsAbsent`: an absent `a` is a result too (`&&=`).
 */
export function storedValueType(target: Type<any> | undefined, value: Type<any> | undefined, keepsAbsent: boolean): Type<any> | undefined
{
    if (!target || !value)
        return undefined;
    const present = (target.kind === 'union' ? target.members : [target]).filter(member => !isAbsent(member));
    const arrays = present.filter(member => !!arrayElementOf(member));
    if (!present.length || !(arrayElementOf(value) ? arrays.length === 1 : isAssignableTo(value, target)))
        return undefined;
    return keepsAbsent || mayBeAbsent(value) ? target : unionOf(present);
}
