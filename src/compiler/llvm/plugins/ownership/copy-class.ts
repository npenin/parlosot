/** The rules a `copy` class must follow. */
import type { Node, Report } from './ast.js';
import { isScalar } from './class-info.js';

/** a raw pointer (not a class reference): copying the bits copies it */
function isRawPointer(type: Node | undefined): boolean
{
    if (type?.['kind'] === 'native')
        return type['native']?.kind === 'jsvalue' || type['native']?.kind === 'ptr' && type['native'].to?.kind !== 'struct';
    return type?.['name'] === 'ptr';
}

/** a `copy` class is duplicated bit for bit, so nothing in it may need a release of its own */
export function checkCopyClass(node: Node, report: Report): void
{
    const name = node['name'];
    if (!node['modifiers'].isNative)
        report(`'copy' requires a native class: '${name}' is not native`, node['loc']);
    if (node['extends'])
        report(`A copy class cannot extend another one ('${name}')`, node['loc']);
    for (const property of node['properties'] as Node[])
        if (!property['static'] && !isScalar(property['type']) && !isRawPointer(property['type']))
            report(`Field '${property['name']}' of copy class '${name}' is not a copy type (a number, a boolean or a ptr)`, property['loc'] ?? node['loc']);
    for (const method of node['methods'] as Node[])
        if (method['name'] === 'drop')
            report(`Copy class '${name}' cannot define drop(): each copy would run it`, method['loc'] ?? node['loc']);
}
