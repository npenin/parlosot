/** Finds what a stored value holds or gives that nothing converts to the object type declared there, by walking both types. */
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { DeclaredParameter } from './_callee-type-params.js';
import { arrayLayoutOf } from './_implicit-casts.js';
import { isObjectConstraint, lookupObjectConstraint } from './_inheritance.js';
import { lookupNamedType, resolveNamedType } from './_later-declaration.js';
import { restIsElement } from './_rest-parameter.js';
import { formatType, substituteTypeParams } from './_type-match.js';
import { nullType, undefinedType, type ClassType, type FunctionType, type Type } from './_types.js';

/** what a value holds or gives (`given`: as it is written), and the object type it would be read as there */
export interface HeldPart
{
    from: Type<any>;
    given: Type<any>;
    readAs: Type<any>;
    /** read so for the constraint of a type parameter, which no place converts to: neither the elements of a literal */
    constrained: boolean;
}

/**
 * The parts of each stored expression that nothing converts (`partsReadAsObjects`): the backend refuses those that are no objects.
 * Beside the nodes, as a walk over them follows everything they have.
 */
export const unconvertedParts = new WeakMap<object, HeldPart[]>();

const isAbsence = (type: Type<any>): boolean => type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);

/** whether `target` (or what it is besides `undefined`) is an object type that declares members: values are then read by name */
export function declaresMembers<Kind>(target: Type<Kind>, context: TypeInferenceContext<Kind>, depth = 0): boolean
{
    const resolved = resolveNamedType(target, context);
    if (!resolved || depth > 4)
        return false;
    if (resolved.kind === 'union')
    {
        const present = resolved.members.filter(member => !isAbsence(member));
        return present.length > 0 && present.every(member => declaresMembers(member, context, depth + 1));
    }
    // (a class keeps its members in its instance type: an object type is what has properties itself)
    if (resolved.kind === 'intersection')
        return resolved.members.every(member => declaresMembers(member, context, depth + 1));
    return 'properties' in resolved && resolved.properties.size > 0;
}

/** the type arguments a type is written with, through the names it is given (`type Sets = Set<string>[]`) */
function typeArgumentsOf(type: Type<any> | undefined, context: TypeInferenceContext<any>): Type<any>[]
{
    for (let step = 0, current = type; current && step < 8; step++)
    {
        if (current.kind === 'class')
            return current.appliedTypeArgs ?? current.cloneTypeArgs ?? [];
        if (current.kind !== 'typeRef')
            return [];
        if (current.typeArgs?.length)
            return current.typeArgs;
        current = current.base ?? (current.name ? lookupNamedType(current.name, context) : undefined);
    }
    return [];
}

/** a member of an object, or of an instance of a class or of its base classes */
function memberOf(type: Type<any> | undefined, name: string | number | Symbol, context: TypeInferenceContext<any>): Type<any> | undefined
{
    for (let step = 0, current = type; current && step < 16; step++)
    {
        const members = current.kind === 'class' ? current.instanceType : current;
        const member = 'properties' in members ? members.properties.get(name) : undefined;
        if (member)
            return member.type;
        current = current.kind === 'class' ? resolveNamedType(current.superClass as Type<any> | undefined, context) : undefined;
    }
    return undefined;
}

/** whether the members of `type` are read by name from a table: an object, an instance of a class that is not native */
const isObjectLike = (type: Type<any>): boolean => 'properties' in type || type.kind === 'class' && type.native === false;

/** what one argument at `index` is stored as: `...operands: Shape[]` takes one element for each */
export function parameterAt(type: FunctionType<any>, index: number, context: TypeInferenceContext<any>, receiver?: unknown): Type<any> | undefined
{
    const rest = type.parameters.findIndex(parameter => parameter.rest);
    if (rest < 0 || index < rest)
        return type.parameters[index]?.type;
    const declared = type.parameters[rest]!.type;
    return restIsElement(declared, receiver, context) ? declared : arrayLayoutOf(declared, context)?.element;
}

/** the object type the type parameter `type` extends. One not inferred yet (a call before the declaration) is not registered: its signature says it */
function objectConstraintOf(type: Type<any>, typeParams: DeclaredParameter[] | undefined, context: TypeInferenceContext<any>): Type<any> | undefined
{
    if (type.kind !== 'typeParam')
        return undefined;
    const { name } = type;
    const registered = lookupObjectConstraint(name) as Type<any> | undefined;
    const declared = registered ? undefined : typeParams?.find(parameter => parameter.name === name)?.constraint;
    return registered ?? (declared && isObjectConstraint(declared, other => lookupNamedType(other, context)) ? declared : undefined);
}

/** Notes the parts of `expression` that nothing converts. Kept from the first time: a declaration then gives its own type to its initializer. */
export function recordParts(expression: ExpressionLite, source: Type<any> | undefined, target: Type<any> | undefined, context: TypeInferenceContext<any>, inside = false, typeParams?: DeclaredParameter[]): void
{
    const parts: HeldPart[] = [];
    if (!unconvertedParts.has(expression))
        partsReadAsObjects(source, target, { context, parts, typeParams, visited: new Map(), numbers: new Map() }, inside);
    // (the elements of a literal are stored one by one, each as its own type)
    const unconverted = (expression as { newType?: string }).newType ? parts.filter(part => part.constrained) : parts;
    if (unconverted.length)
        unconvertedParts.set(expression, unconverted);
}

/**
 * The types of the members of a generic class that is not native, for the type arguments `given` and `declared`. What is just a `T`, held or
 * given, is a value that says what it is: only what is made of it (`T[]`) differs.
 */
function eachHeldMember(type: ClassType<any>, given: Type<any>[], declared: Type<any>[], visit: (held: Type<any>, stored: Type<any>) => void): void
{
    const names = (type.typeParams ?? []).map(parameter => parameter.name);
    const bind = (args: Type<any>[]) => new Map(names.flatMap((name, index): [string, Type<any>][] => args[index] ? [[name, args[index]]] : []));
    const givenEnv = bind(given), declaredEnv = bind(declared);
    const walk = (member: Type<any> | undefined): void =>
    {
        if (!member || names.includes((member as { name?: string }).name ?? ''))
            return;
        if (member.kind === 'function')
        {
            member.parameters.forEach(parameter => walk(parameter.type));
            return walk(member.returnType);
        }
        if (member.kind === 'union')
            return member.members.forEach(walk);
        visit(substituteTypeParams(member, givenEnv), substituteTypeParams(member, declaredEnv));
    };
    for (const property of type.instanceType.properties.values())
        walk(property.type);
}

/** one walk over a pair of types */
interface Walk
{
    context: TypeInferenceContext<any>;
    parts: HeldPart[];
    typeParams: DeclaredParameter[] | undefined;
    /** the pairs already looked at: types refer to each other, and to themselves */
    visited: Map<Type<any>, Map<Type<any>, Set<string>>>;
    /** a number for each type without a name */
    numbers: Map<Type<any>, number>;
}

/** the name and the type arguments a type is written with; a specialized class keeps its own */
function writtenAs(type: Type<any>): { name: string | undefined; typeArgs: Type<any>[] }
{
    const { name, base, typeArgs, appliedTypeArgs, cloneTypeArgs } = type as { name?: string; base?: { name?: string }; typeArgs?: Type<any>[]; appliedTypeArgs?: Type<any>[]; cloneTypeArgs?: Type<any>[] };
    return { name: name ?? base?.name, typeArgs: typeArgs ?? appliedTypeArgs ?? cloneTypeArgs ?? [] };
}

/** `type` as it is written, `Map<string, #1>` with a number for what has no name: writing recursive types out takes gigabytes */
function shortName(type: Type<any>, walk: Walk, depth = 0): string
{
    const { name, typeArgs } = writtenAs(type);
    // (the `T` of a called function is not the `type T` of the program that calls it)
    if (name && type.kind === 'typeParam')
        return `${name} the parameter`;
    if (name && depth < 4)
        return typeArgs.length ? `${name}<${typeArgs.map(argument => shortName(argument, walk, depth + 1)).join()}>` : name;
    if (!walk.numbers.has(type))
        walk.numbers.set(type, walk.numbers.size);
    return `#${walk.numbers.get(type)}`;
}

/** whether the walk was already at these types with these type arguments; notes that it was */
function visited(walk: Walk, from: Type<any>, to: Type<any>, given: Type<any>[], declared: Type<any>[]): boolean
{
    let targets = walk.visited.get(from);
    if (!targets)
        walk.visited.set(from, targets = new Map());
    let applied = targets.get(to);
    if (!applied)
        targets.set(to, applied = new Set());
    const written = `${given.map(argument => shortName(argument, walk)).join()} ${declared.map(argument => shortName(argument, walk)).join()}`;
    if (applied.has(written))
        return true;
    applied.add(written);
    return false;
}

/**
 * `Parameters<typeof f>[0]`: read as an array of fixed length, like `u8[4]` (ROADMAP.md). When what is before the `[0]` could not be resolved
 * either, nothing is known of the type: such a cast is not checked.
 */
function isUnresolvedIndex(type: Type<any>, context: TypeInferenceContext<any>): boolean
{
    const { fixedLength, typeArgs } = type as { fixedLength?: number; typeArgs?: Type<any>[] };
    return fixedLength !== undefined && !resolveNamedType(typeArgs?.[0], context);
}

/**
 * `Box<A>` and `Box<B>`: they differ by their arguments only, so when nothing in those is read as an object nothing in the members is.
 * (Expanding them instead makes every type they refer to again: gigabytes for the types of this very folder.)
 */
function sameButForArguments(source: Type<any>, target: Type<any>, walk: Walk, depth: number): boolean
{
    const from = writtenAs(source), to = writtenAs(target);
    if (!from.name || from.name !== to.name || !from.typeArgs.length || from.typeArgs.length !== to.typeArgs.length)
        return false;
    const found: HeldPart[] = [];
    const probe: Walk = { context: walk.context, parts: found, typeParams: walk.typeParams, visited: new Map(), numbers: walk.numbers };
    from.typeArgs.forEach((argument, index) => partsReadAsObjects(argument, to.typeArgs[index], probe, true, depth + 1));
    return !found.length;
}

/**
 * Adds to `parts` what a `source` has that is read as an object where a `target` is declared: `[Set<string>, Shape]` for a `Set<string>[]`
 * stored as a `Shape[]`. A value stored as an object type is converted there and then; what an array holds or a function gives is not.
 */
function partsReadAsObjects(source: Type<any> | undefined, target: Type<any> | undefined, walk: Walk, inside = false, depth = 0): void
{
    const { context, parts, typeParams } = walk;
    if (!source || !target || source === target || depth > 12 || shortName(source, walk) === shortName(target, walk) || sameButForArguments(source, target, walk, depth) || isUnresolvedIndex(source, context))
        return;
    const from = resolveNamedType(source, context), to = resolveNamedType(target, context);
    // `<T extends Shape>`: one copy of the function reads every `T` as an object
    const constraint = objectConstraintOf(target, typeParams, context);
    if (from && (constraint || inside && declaresMembers(target, context)) && from.kind !== 'union' && from.kind !== 'typeParam' && !isObjectLike(from))
        parts.push({ from, given: source, readAs: constraint ?? target, constrained: !!constraint });
    const given = typeArgumentsOf(source, context), declared = typeArgumentsOf(target, context);
    if (!from || !to || from === to && !given.length || visited(walk, from, to, given, declared))
        return;
    if (from.kind === 'narrow')
        return partsReadAsObjects(from.of, target, walk, inside, depth + 1);
    // (a union of several is a value that says what it is)
    const only = (type: Type<any>): Type<any> | undefined =>
    {
        const present = type.kind === 'union' ? type.members.filter(member => !isAbsence(member)) : [];
        return present.length === 1 ? present[0] : undefined;
    };
    if (from.kind === 'union' || to.kind === 'union')
        return partsReadAsObjects(from.kind === 'union' ? only(from) : source, to.kind === 'union' ? only(to) : target, walk, inside, depth + 1);
    const part = (given: Type<any> | undefined, declared: Type<any> | undefined): void => partsReadAsObjects(given, declared, walk, true, depth + 1);
    if (from.kind === 'function' && to.kind === 'function')
    {
        for (let index = 0; index < Math.max(from.parameters.length, to.parameters.length); index++)
            part(parameterAt(to, index, context), parameterAt(from, index, context));
        return part(from.returnType, to.returnType);
    }
    if (from.kind === 'tuple' && to.kind === 'tuple')
        return to.elements.forEach((element, index) => part(from.elements[index]?.type, element.type));
    const sameClass = from.kind === 'class' && to.kind === 'class' && (from.name === to.name || !!arrayLayoutOf(source, context) && !!arrayLayoutOf(target, context));
    if (sameClass && isObjectLike(from))
        return eachHeldMember(from, given, declared, (held, stored) => partsReadAsObjects(held, stored, walk, false, depth + 1));
    // a native container has its values as they are. (`Iterable<[string, Shape]>` for a map: one argument for its two)
    if (!isObjectLike(from) && (sameClass || to.kind !== 'class'))
    {
        const entry = given.length > declared.length ? resolveNamedType(declared[0], context) : undefined;
        const stored = entry?.kind === 'tuple' ? entry.elements.map(element => element.type) : declared;
        if (given.length === stored.length)
            return stored.forEach((argument, index) => part(given[index], argument));
    }
    // (a property holds a value that says what it is, and so does what the methods of a wrapped native object give)
    if (isObjectLike(from) && 'properties' in to)
        for (const [name, property] of to.properties)
            partsReadAsObjects(memberOf(from, name, context), property.type, walk, false, depth + 1);
}

/** what to say about a part that is no object, for the place of the conversion */
export function describeMisread({ given, readAs }: HeldPart): string
{
    const name = (type: Type<any>) => formatType(type).replace(/~|\b(native|class) /g, '');
    return `'${name(given)}' cannot stand for '${name(readAs)}' inside another type or as a type argument: its values are not converted there. Convert them one by one, each to a '${name(readAs)}', or declare '${name(given)}' itself`;
}
