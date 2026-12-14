/**
 * `import.meta.url` of a native program: there is no module loader at run time, so it is the file URL the module had
 * when it was compiled, written into the program as a string. (The program then finds what it names that way only
 * where the sources were at build time.)
 */
import { pathToFileURL } from 'node:url';
import type { Statement } from '../../../parser/statements/index.js';

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node
{
    return typeof value === 'object' && value !== null;
}

/** `<source>.<name>` */
function member(node: unknown, name: string): Node | undefined
{
    if (!isNode(node) || node.type !== 'member' || !isNode(node.member))
        return undefined;
    return (node.member.value ?? node.member.name) === name && isNode(node.source) ? node.source : undefined;
}

/** replaces every `import.meta.url` of a parsed module by the module's URL */
export function resolveImportMeta(modulePath: string, program: { statements: Statement[] }): void
{
    const seen = new Set<object>();
    const url = pathToFileURL(modulePath).href;
    const isImportMetaUrl = (node: unknown): node is Node =>
    {
        const source = member(node, 'url');
        const meta = source && member(source, 'meta');
        return !!meta && meta.type === 'param' && meta.name === 'import';
    };
    const visit = (node: Node): void =>
    {
        if (seen.has(node))
            return;
        seen.add(node);
        for (const key of Object.keys(node))
        {
            const value = node[key];
            if (isImportMetaUrl(value))
                node[key] = { type: 'const', value: url, loc: value.loc };
            else if (isNode(value))
                visit(value);
        }
    };
    visit(program);
}
