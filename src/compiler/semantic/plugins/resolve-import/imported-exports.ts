import type { Program } from '../../../../parser/statements/index.js';

/**
 * `import { a } from './x'; export { a };` passes `a` on, as `export { a } from './x'` does: written as that, so that the module
 * exports it (and links it) the same way. The import stays, for the module's own uses.
 */
export function reexportImportedNames(program: Program): void
{
    type Specifier = { name: string; alias?: string | undefined };
    type Statement = { statementKind?: string; from?: string; imports?: Specifier[]; exports?: Specifier[]; declaration?: unknown; loc?: unknown };
    const statements = program.statements as unknown as Statement[];
    const imported = new Map<string, { from: string; name: string }>();
    for (const statement of statements)
        if (statement.statementKind === 'import-declaration')
            for (const specifier of statement.imports ?? [])
                if (specifier.name !== '*')
                    imported.set(specifier.alias ?? specifier.name, { from: statement.from!, name: specifier.name });
    if (imported.size === 0)
        return;
    const passedOn: Statement[] = [];
    for (const statement of statements)
    {
        if (statement.statementKind !== 'export-declaration' || statement.declaration || !statement.exports?.length)
            continue;
        const own: Specifier[] = [];
        for (const specifier of statement.exports)
        {
            const origin = imported.get(specifier.name);
            if (!origin)
            {
                own.push(specifier);
                continue;
            }
            const alias = specifier.alias ?? specifier.name;
            const specifiers: Specifier[] = [{ name: origin.name, alias: alias === origin.name ? undefined : alias }];
            passedOn.push({
                statementKind: 'export-declaration',
                exports: specifiers,
                declaration: { statementKind: 'import-declaration', from: origin.from, imports: specifiers, loc: statement.loc },
                loc: statement.loc,
            });
        }
        statement.exports = own;
    }
    for (const statement of passedOn)
        statements.push(statement);
}
