import type { Located } from '../../../../shared/extensions.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';
import { implicitImportList } from '../../../runtime-classes.js';
import type { Program } from '../../../../parser/statements/index.js';

/**
 * Implicit imports (runtime-classes.ts: host globals that are really modules, the array class): a program that mentions
 * `name` (or every program, for `always`) without declaring or importing it gets `import { name } from '<module>'` prepended. Runs in the resolveImport phase, so inference sees the import.
 */

export function injectHostGlobalImports(program: Located & Program, sourcePath: string | undefined, runtimeDirectory: string, inModuleGraph = true, skipDialectRuntimeImports = false): void
{
    // runtime sources are compiled as part of the language; only user code (the compiler's own `.ts` files of that folder too) and host shims use host globals
    const inRuntimeSource = !!sourcePath?.startsWith(runtimeDirectory) && isRuntimeSource(sourcePath) && !/\/node-[a-z]+\.tsn$/.test(sourcePath);
    for (const { name, exportName, from, when, triggeredBy, inRuntime } of implicitImportList())
    {
        if (inRuntimeSource && !inRuntime)
            continue;
        if (skipDialectRuntimeImports && (from.endsWith('.tsn') || from.startsWith('node:')))
            continue;
        const declared = program.statements.some(statement => statement.statementKind === 'import-declaration'
            && (statement as { imports?: { name: string; alias?: string }[] }).imports?.some(item => (item.alias ?? item.name) === name));
        // the module's own class of that name hides the global
        const own = when === 'used' && program.statements.some(statement => (statement as { statementKind?: string; name?: unknown }).statementKind === 'class-declaration'
            && (statement as { name?: unknown }).name === name);
        if (declared || own || sourcePath === from || sourcePath?.endsWith(`/${from.replace('node:', 'node-')}.tsn`))
            continue;
        // an `always` import needs a module graph: a snippet compiled from memory has no file to resolve it from
        if (when === 'always')
        {
            if (!sourcePath || !inModuleGraph)
                continue;
            program.statements.unshift({ statementKind: 'import-declaration', from, imports: [{ name }] } as never);
            continue;
        }
        let used = false;
        const renamed: { name?: unknown; writtenName?: string }[] = [];
        const seen = new Set<object>();
        const scan = (value: unknown): void =>
        {
            if (typeof value !== 'object' || value === null || seen.has(value))
                return;
            seen.add(value);
            // (arrays and native objects first, elements read through `any`: natively a field read needs a plain object,
            // and only an index of an `any` looks at how the array stores its elements)
            if (Array.isArray(value))
            {
                const items: any = value;
                for (let i = 0; i < items.length; i++)
                    scan(items[i]);
                return;
            }
            if (value instanceof Map || value instanceof Set || value instanceof RegExp)
                return;
            // (`type` is a node's kind or a parameter's declared type: natively a field typed `string` is not checked when read)
            const candidate = value as { type?: unknown; kind?: unknown; name?: unknown };
            if (candidate.type === 'param' && candidate.name === name || triggeredBy?.(candidate))
                used = true;
            // `WeakMap` is the runtime `Map`: every mention (value or type) is renamed
            if (exportName && candidate.name === name && (candidate.type === 'param' || candidate.kind === 'typeRef'))
                renamed.push(candidate);
            for (const child of Object.values(value))
                scan(child);
        };
        for (const statement of program.statements)
            if (statement.statementKind !== 'import-declaration')
                scan(statement);
        if (used)
        {
            for (const node of renamed)
            {
                node.name = exportName;
                node.writtenName = name;
            }
            // the runtime class itself is pulled in by the string-usage phase (`new Map` / `new Set`)
            if (exportName)
                continue;
            program.statements.unshift({ statementKind: 'import-declaration', from, imports: [{ name }] } as never);
        }
    }
}
