/**
 * Where an exported name comes from. An importer may ask for a name that is not the one of the symbol
 * (`export { g as h }`, `export default g`), and get it from a module that only passes it on (`export .. from`).
 */

import path from 'node:path';
import { declaredName } from '../type-inference/_templates.js';
import { resolveImportPath } from './root.js';

export interface ExportOrigin
{
    /** the name of its symbol, as the declaring module has it (`<module>_f` for a renamed function) */
    readonly symbol: string;
    /** a `const` / `let` (a global to read), not a function or class */
    readonly isVariable: boolean;
    readonly modulePath: string;
}

type Specifier = { name: string; alias?: string | undefined; exportedAs?: string | undefined };
type Statement = {
    statementKind?: string;
    declaration?: Statement;
    expression?: Statement;
    name?: string;
    /** what a function or class renamed for the link is called in the source */
    sourceName?: string;
    exports?: Specifier[];
    imports?: Specifier[];
    from?: string;
};

/** the statements of a compiled module */
export type ModuleStatements = (modulePath: string) => unknown[] | undefined;

export function exportOrigin(statementsOf: ModuleStatements, modulePath: string, exportName: string, seen: Set<string> = new Set()): ExportOrigin | undefined
{
    const key = `${modulePath}\n${exportName}`;
    if (seen.has(key))
        return undefined;
    seen.add(key);
    const statements = statementsOf(modulePath) as Statement[] | undefined;
    if (!statements)
        return undefined;
    const from = (specifier: string, name: string): ExportOrigin | undefined =>
        exportOrigin(statementsOf, resolveImportPath(specifier, path.dirname(modulePath)), name, seen);

    /** a name of the module's own scope: declared here, or imported */
    const local = (name: string): ExportOrigin | undefined =>
    {
        for (const statement of statements)
        {
            const declaration = statement.statementKind === 'export-declaration' ? statement.declaration : statement;
            if (!declaration)
                continue;
            if (declaration.statementKind === 'import-declaration')
            {
                const imported = statement === declaration ? declaration.imports?.find(specifier => (specifier.alias ?? specifier.name) === name) : undefined;
                if (imported)
                    return from(declaration.from!, imported.name);
            }
            else
            {
                const own = declaredName(declaration);
                if (own !== undefined && (own === name || sourceNameOf(declaration) === name))
                    return { symbol: own, isVariable: declaration.statementKind === 'variable-declaration', modulePath };
            }
        }
        return undefined;
    };

    const passedOn: string[] = [];
    for (const statement of statements)
    {
        if (statement.statementKind !== 'export-declaration')
            continue;
        const declaration = statement.declaration;
        if (declaration?.statementKind === 'import-declaration')
        {
            for (const specifier of declaration.imports ?? [])
                if (specifier.name === '*' && !specifier.alias)
                    passedOn.push(declaration.from!);
                else if ((specifier.alias ?? specifier.name) === exportName || specifier.exportedAs === exportName)
                    return from(declaration.from!, specifier.name);
            continue;
        }
        const listed = statement.exports?.find(specifier => (specifier.alias ?? specifier.name) === exportName);
        if (listed)
            return local(listed.name);
        // (`export default function f` exports `f` as `default` only)
        if (declaration && !statement.exports?.length && (declaredName(declaration) === exportName || sourceNameOf(declaration) === exportName))
            return local(exportName);
    }
    if (exportName !== 'default')
        for (const specifier of passedOn)
        {
            const origin = from(specifier, exportName);
            if (origin)
                return origin;
        }
    return undefined;
}

/** `declaredName` as the source wrote it: a function renamed for the link keeps it in `sourceName` */
export function sourceNameOf(statement: unknown): string | undefined
{
    let declaration = statement as Statement;
    if (declaration.statementKind === 'export-declaration' && declaration.declaration)
        declaration = declaration.declaration;
    if (declaration.statementKind === 'expression' && declaration.expression)
        declaration = declaration.expression;
    return declaration.sourceName ?? declaredName(statement);
}
