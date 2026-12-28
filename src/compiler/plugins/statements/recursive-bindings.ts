/**
 * Functions of plain JavaScript held by a `const` or a `let` that call themselves, directly or through others of their statement list
 * (`const even = n => n === 0 || odd(n - 1); const odd = ..`): nothing says what they return before their body is read, so they are marked
 * for the inference to write their signature first (variable-declaration.ts), as function-hoisting.ts does for a declaration.
 */
import type { Statement } from '../../../parser/statements/index.js';
import { referencedNames } from './function-hoisting.js';

interface Binding
{
    statementKind?: string;
    name?: unknown;
    initializer?: { type?: string };
    selfReferencing?: boolean;
}

function markIn(statements: readonly unknown[]): void
{
    const uses = new Map<string, Set<string>>();
    const bindings = new Map<string, Binding>();
    for (const statement of statements)
    {
        const written = statement as { statementKind?: string; declaration?: unknown };
        const binding = (written.statementKind === 'export-declaration' && written.declaration ? written.declaration : statement) as Binding;
        if (binding.statementKind !== 'variable-declaration' || typeof binding.name !== 'string' || binding.initializer?.type !== 'function-declaration')
            continue;
        bindings.set(binding.name, binding);
        uses.set(binding.name, referencedNames(binding.initializer, new Set()));
    }
    for (const [name, binding] of bindings)
        if (reaches(name, name, uses, new Set()))
            binding.selfReferencing = true;
}

function reaches(from: string, target: string, uses: Map<string, Set<string>>, seen: Set<string>): boolean
{
    for (const used of uses.get(from) ?? [])
    {
        if (used === target)
            return true;
        if (!uses.has(used) || seen.has(used))
            continue;
        seen.add(used);
        if (reaches(used, target, uses, seen))
            return true;
    }
    return false;
}

function visit(node: unknown, seen: Set<object>): void
{
    if (typeof node !== 'object' || node === null || seen.has(node))
        return;
    seen.add(node);
    if (!Array.isArray(node) && Array.isArray((node as { statements?: unknown }).statements))
        markIn((node as { statements: unknown[] }).statements);
    for (const child of Array.isArray(node) ? node : Object.values(node))
        visit(child, seen);
}

/** marks the bindings of a parsed JavaScript program that hold a function which may call itself */
export function markRecursiveBindings(program: { statements: Statement[] }): void
{
    visit(program, new Set());
}
