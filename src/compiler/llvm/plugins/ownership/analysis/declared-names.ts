/** Counts how many times a function declares each name: one declared twice cannot be followed by its name. */
import { visit, type Node } from '../ast.js';

export function countDeclarations(fn: Node): Map<string, number>
{
    const declarations = new Map<string, number>();
    const count = (name: unknown) =>
    {
        if (typeof name === 'string')
            declarations.set(name, (declarations.get(name) ?? 0) + 1);
    };
    for (const parameter of fn['parameters'] as Node[])
        count(parameter['name']);
    // a function written inside has names of its own: what it sees of this one, it captures
    const inner = new Set<Node>();
    visit(fn['body'], node =>
    {
        if (node['type'] === 'function-declaration' && typeof node['name'] === 'string' && node['name'].startsWith('anonymous<'))
        {
            for (const parameter of node['parameters'] as Node[])
                visit(parameter, child => inner.add(child));
            visit(node['body'], child => inner.add(child));
        }
    });
    visit(fn['body'], node =>
    {
        if (inner.has(node))
            return;
        if (node['statementKind'] === 'variable-declaration' || node['type'] === 'parameter-declaration' || node['type'] === 'function-declaration')
            count(node['name']);
        count(node['catchVariable']);
    });
    return declarations;
}
