import { BOXED_SUFFIX, isBoxedTypeParamName } from './_inheritance.js';
import type { TypeParam } from './_types.js';

/**
 * Binds every reference to a type parameter to the declaration it stands for, right after a module is parsed.
 *
 * The parser reads `T` as a reference to something named `T`. What it names depends on where it is written: this pass knows the classes, functions,
 * interfaces and aliases around it, so it turns the reference into a `typeParam`. No later phase has to guess from the name, which a class or an
 * interface of the program may have too, or to have seen the declaration first (a module of an import cycle has not).
 */

type Scope = ReadonlyMap<string, TypeParam<unknown>>;

interface TypeNode
{
    kind?: unknown;
    name?: unknown;
    base?: unknown;
    modulePath?: unknown;
    typeArgs?: unknown[] | undefined;
    statementKind?: unknown;
    source?: unknown;
    statements?: unknown;
    type?: unknown;
    methods?: unknown;
    modifiers?: { isNative?: boolean } | undefined;
}

/** built-in declarations the parser refers to: shared by every module, and complete already */
const sharedDeclarations = new Set<unknown>(['class', 'primitive', 'native', 'generic']);
/** `overloads`: the operators, shared as well */
const skippedKeys = new Set<string>(['loc', 'parent', 'overloads']);
/** where a class or an interface, a function, and a function type keep their type parameters */
const parameterKeys = ['types', 'generic', 'typeParams'];

const bound = new WeakSet<object>();

/** one walk over a module */
interface Walk
{
    seen: Set<object>;
    /** the methods of native classes and those of interfaces: how these have the values of their type parameters held */
    held: Map<object, 'box' | 'raw'>;
}

export function bindTypeParams(program: object): void
{
    // (the hook runs again on a module another compilation adopts: its nodes lead to other modules by then)
    if (bound.has(program))
        return;
    bound.add(program);
    visit(program, new Map<string, TypeParam<unknown>>(), { seen: new Set<object>(), held: new Map<object, 'box' | 'raw'>() });
}

function visit(value: unknown, scope: Scope, walk: Walk): void
{
    if (typeof value !== 'object' || value === null || walk.seen.has(value))
        return;
    walk.seen.add(value);
    if (Array.isArray(value))
    {
        for (const item of value)
            visit(item, scope, walk);
        return;
    }
    if (value instanceof Map)
    {
        for (const item of value.values())
            visit(item, scope, walk);
        return;
    }
    const node = value as TypeNode;
    if (sharedDeclarations.has(node.kind))
        return;
    const inner = scopeOf(node, scope);
    markStorage(node, walk.held);
    if (bindReference(node, inner))
        return;
    for (const [key, child] of Object.entries(value))
        if (!skippedKeys.has(key))
            visit(child, inner, walk);
}

/** makes `node` the type parameter it names, if it names one */
function bindReference(node: TypeNode, scope: Scope): boolean
{
    if (node.kind !== 'typeRef' || typeof node.name !== 'string' || node.base || node.modulePath || node.typeArgs?.length || !scope.has(node.name))
        return false;
    node.kind = 'typeParam';
    // (the parameter says how its values are held: see `markStorage`)
    node.name = scope.get(node.name)!.name;
    node.typeArgs = undefined;
    return true;
}

/** the type parameters known inside `node`: those around it, without the names it declares anew, and its own */
function scopeOf(node: TypeNode, scope: Scope): Scope
{
    const own = declaredParameters(node);
    const hidden = scope.size && Array.isArray(node.statements) ? node.statements.map(declaredTypeName).filter(name => name !== undefined && scope.has(name)) : [];
    if (!own.length && !hidden.length)
        return scope;
    const inner = new Map<string, TypeParam<unknown>>(scope);
    for (const name of hidden)
        inner.delete(name as string);
    for (const parameter of own)
        inner.set(parameter.name, parameter);
    return inner;
}

/**
 * Generic code holds the values of a parameter `T` of a plain class or function as tagged boxes, which its name says from now on (`T$box`); a native
 * class, copied for its type arguments, holds them as they are. A constrained parameter is decided later (`_object-constraints.ts`), but for an
 * interface: plain classes implement it, and an object literal may.
 */
function markStorage(node: TypeNode, held: Walk['held']): void
{
    const isInterface = node.statementKind === 'interface-declaration';
    const isClass = node.statementKind === 'class-declaration';
    const isNative = isClass && !!node.modifiers?.isNative;
    if (isInterface || isNative)
        for (const method of (node.methods ?? []) as object[])
            held.set(method, isInterface ? 'box' : 'raw');
    const asMethod = held.get(node);
    if (isNative || asMethod === 'raw' || !isClass && !isInterface && !asMethod && node.type !== 'function-declaration')
        return;
    for (const parameter of declaredParameters(node))
        if ((!parameter.constraint || isInterface || asMethod === 'box') && !isBoxedTypeParamName(parameter.name))
            parameter.name += BOXED_SUFFIX;
}

function declaredParameters(node: TypeNode): TypeParam<unknown>[]
{
    // `type Pair<A, B> = ..`: the parameters are on the name the alias is given
    const owner = (node.statementKind === 'type-alias-declaration' ? node.source : node) as Record<string, unknown> | undefined;
    const found: TypeParam<unknown>[] = [];
    for (const key of parameterKeys)
    {
        const parameters = owner?.[key];
        if (Array.isArray(parameters))
            for (const parameter of parameters as (TypeParam<unknown> | undefined)[])
                // (`typeParams` are the arguments on a reference, `Box<string>`)
                if (parameter?.kind === 'typeParam' && typeof parameter.name === 'string')
                    found.push(parameter);
    }
    return found;
}

/** the type a statement of a block declares: a local class `T` is not the `T` of the function around it */
function declaredTypeName(statement: unknown): string | undefined
{
    const declaration = statement as TypeNode | undefined;
    const kind = declaration?.statementKind;
    if (kind === 'class-declaration' || kind === 'interface-declaration' || kind === 'enum-declaration')
        return typeof declaration!.name === 'string' ? declaration!.name : undefined;
    if (kind === 'type-alias-declaration')
        return (declaration!.source as { name?: string } | undefined)?.name;
    return undefined;
}
