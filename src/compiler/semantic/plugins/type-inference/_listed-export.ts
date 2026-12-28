/** What `export { f, g as h }` exports, in a module that is only parsed (an import cycle asks for its names before it is typed). */
import type { Program } from '../../../../parser/statements/index.js';

type Declaration = { statementKind?: string; type?: string; name?: string; sourceName?: string };
type Statement = Declaration & { declaration?: Declaration; expression?: Declaration; from?: string; exports?: { name: string; alias?: string | undefined }[] };

/** the function or the variable that the module lists as `name`, or whose symbol is `name` (a function renamed for the link is `<module>_f`) */
export function listedExport(program: Program, name: string): Declaration | undefined
{
    const statements = program.statements as unknown as Statement[];
    for (const statement of statements)
        if (statement.statementKind === 'export-declaration' && !statement.declaration)
            for (const specifier of statement.exports ?? [])
                for (const candidate of statements)
                {
                    // (`function f() {}` is parsed as an expression statement holding the declaration)
                    const held = candidate.statementKind === 'expression' ? candidate.expression : candidate.declaration ?? candidate;
                    if (held && (held.sourceName ?? held.name) === specifier.name && (held.type === 'function-declaration' || held.statementKind === 'variable-declaration')
                        && ((specifier.alias ?? specifier.name) === name || held.name === name))
                        return held;
                }
    return undefined;
}
