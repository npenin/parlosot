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
}

/** built-in declarations the parser refers to: shared by every module, and complete already */
const sharedDeclarations = new Set<unknown>(['class', 'primitive', 'native', 'generic']);
/** `overloads`: the operators, shared as well */
const skippedKeys = new Set<string>(['loc', 'parent', 'overloads']);
/** where a class or an interface, a function, and a function type keep their type parameters */
const parameterKeys = ['types', 'generic', 'typeParams'];

const bound = new WeakSet<object>();

export function bindTypeParams(program: object): void
{
    // (the hook runs again on a module another compilation adopts: its nodes lead to other modules by then)
    if (bound.has(program))
        return;
    bound.add(program);
    visit(program, new Map<string, TypeParam<unknown>>(), new Set<object>());
}

function visit(value: unknown, scope: Scope, seen: Set<object>): void
{
    if (typeof value !== 'object' || value === null || seen.has(value))
        return;
    seen.add(value);
    if (Array.isArray(value))
    {
        for (const item of value)
            visit(item, scope, seen);
        return;
    }
    if (value instanceof Map)
    {
        for (const item of value.values())
            visit(item, scope, seen);
        return;
    }
    const node = value as TypeNode;
    if (sharedDeclarations.has(node.kind))
        return;
    const inner = scopeOf(node, scope);
    if (bindReference(node, inner))
        return;
    for (const [key, child] of Object.entries(value))
        if (!skippedKeys.has(key))
            visit(child, inner, seen);
}

/** makes `node` the type parameter it names, if it names one */
function bindReference(node: TypeNode, scope: Scope): boolean
{
    if (node.kind !== 'typeRef' || typeof node.name !== 'string' || node.base || node.modulePath || node.typeArgs?.length || !scope.has(node.name))
        return false;
    node.kind = 'typeParam';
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
