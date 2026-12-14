/**
 * `T[]` of a destructible `T` as the ownership checks see it (stage 7d): a class with one owner, destroyed with what it
 * holds. Its methods are followed by name; any other one is refused, like an unknown method of a destructible object.
 */
import { typeName, type Node, type Report } from './ast.js';
import type { ClassInfo } from './analysis.js';

/** how many elements one `push` may be given */
const rest = 16;

export const isArrayLiteral = (node: Node | undefined): boolean => node?.['type'] === 'new' && node['newType'] === '[';

/** the class of `array[index]` (not of a property, like `length`); undefined when `info` is not an owning array */
export function elementClass(info: ClassInfo | undefined, member: Node | undefined): string | undefined
{
    if (info?.element === undefined || member?.['type'] === 'const' && typeof member['value'] === 'string')
        return undefined;
    return info.element;
}

/** `push` takes its arguments over */
function push(array: string, element: string, name: string): Node
{
    const parameters: Node[] = [];
    for (let i = 0; i < rest; i++)
        parameters.push({ name: `item${i}`, declaredType: { name: element } });
    return { type: 'function-declaration', name, parameters, ownershipTrusted: true, className: array };
}

/** to call once the destructible classes are known: gives each its array class, and asks for the array's destructor */
export function addOwningArrays(classNodes: Node[], classes: Map<string, ClassInfo>, report: Report): void
{
    for (const node of classNodes)
    {
        const element = node['name'] as string;
        if (!classes.get(element)?.sole || !node['ownershipDestroy'])
            continue;
        const name = `${element}[]`;
        const methods = new Map(['push', 'push1'].map(method => [method, { node: push(name, element, method), className: name, exclusive: true }]));
        classes.set(name, {
            copy: false, plain: false, fields: new Set(['length']), scalarFields: new Set(['length']), borrowFields: new Map(), constructorNode: undefined,
            fieldClasses: new Map(), methods, sole: true, hasDrop: false, cloneMethod: undefined, cloneable: false, owning: new Map(),
            storedParameters: new Set(), element,
        });
        node['ownershipDestroy'].array = true;
    }
    for (const node of classNodes)
        for (const property of node['properties'] as Node[])
            if (classes.get(typeName(property['type']) ?? '')?.element !== undefined)
                report(`A field cannot hold an array that owns its elements yet ('${node['name']}.${property['name']}')`, property['loc'] ?? node['loc']);
}
