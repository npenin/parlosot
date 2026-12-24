/** What `'key' in value` says about a `value` that is one of several types. */
import type { NarrowingFact } from './_narrowing.js';
import { unionOf } from './_type-match.js';
import { anyType, nullType, undefinedType, unknownType, type Type } from './_types.js';

type Resolve = (type: Type<any>) => Type<any> | undefined;

/** whether `type` holds `undefined`: a field of such a type may never have been set */
function allowsUndefined(type: Type<any>, resolve: Resolve): boolean
{
    const resolved = resolve(type) ?? type;
    if (resolved.kind === 'union')
        return resolved.members.some(member => allowsUndefined(member, resolve));
    return resolved.kind === 'typeRef' || resolved.kind === 'typeParam' || resolved.kind === 'primitive' && [undefinedType.name, anyType.name, unknownType.name].includes(resolved.name);
}

/** whether a value of `type` has the property `name`; `maybe` when it may be left out, or nothing says so */
function hasProperty(type: Type<any>, name: PropertyKey, resolve: Resolve): 'yes' | 'no' | 'maybe'
{
    let current: Type<any> | undefined = resolve(type) ?? type;
    // (the test throws on these)
    if (current.kind === 'primitive' && (current.name === undefinedType.name || current.name === nullType.name))
        return 'no';
    if (current.kind === 'intersection')
    {
        const found = current.members.map(member => hasProperty(member, name, resolve));
        return found.includes('yes') ? 'yes' : found.includes('maybe') ? 'maybe' : 'no';
    }
    // (a class and those it extends)
    for (let step = 0; current && step < 16; step++)
    {
        const members: Type<any> = current.kind === 'class' ? current.instanceType : current;
        if (!('properties' in members))
            return 'maybe';
        const property = members.properties.get(name as string);
        if (property)
            // (in a class `optional` says it may be left out of what makes one: an initialized field is there)
            return (current.kind === 'class' ? allowsUndefined(property.type, resolve) : property.optional) ? 'maybe' : 'yes';
        if (members.indexSignature)
            return 'maybe';
        if (current.kind !== 'class' || !current.superClass)
            return 'no';
        const parent = current.superClass as Type<any>;
        current = resolve(parent) ?? parent;
    }
    return 'maybe';
}

/**
 * The members of the union `type` that have the property where the test is true, those that can be without it where it is false.
 * Nothing when that leaves every member on both sides, or none on one of them: the value is then not what its type says.
 */
export function propertyFact(key: PropertyKey, type: Type<any>, name: PropertyKey, resolve: Resolve): NarrowingFact<any> | undefined
{
    const members = (union: Type<any>, depth: number): Type<any>[] =>
    {
        const resolved = resolve(union) ?? union;
        return resolved.kind === 'union' && depth < 8 ? resolved.members.flatMap(member => members(member, depth + 1)) : [union];
    };
    const all = members(type, 0);
    const answers = all.map(member => hasProperty(member, name, resolve));
    const having = all.filter((_, index) => answers[index] !== 'no'), without = all.filter((_, index) => answers[index] !== 'yes');
    if (all.length < 2 || !having.length || !without.length || having.length === all.length && without.length === all.length)
        return undefined;
    return { key, whenTrue: unionOf(having), whenFalse: unionOf(without) };
}
