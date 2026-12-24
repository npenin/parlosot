/**
 * `T[]` of a destructible `T` as the ownership checks see it (stage 7d): a class with one owner, destroyed with what it
 * holds. Its methods are followed by name; any other one is refused, like an unknown method of a destructible object.
 */
import type { Node } from './ast.js';
import type { ClassInfo } from './class-info.js';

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

/** one of the array's methods, followed by name: what it takes over, lends and hands out is in its signature */
function method(array: string, name: string, parameters: Node[], returns?: { type: string, borrow?: 'exclusive' | 'readonly' }): Node
{
    const signature: Node = { type: 'function-declaration', name, parameters, ownershipTrusted: true, className: array, visibility: 'public' };
    if (returns)
        signature['returnType'] = { name: returns.type };
    if (returns?.borrow)
        signature['returnBorrow'] = { exclusive: returns.borrow === 'exclusive' };
    return signature;
}

/**
 * The methods of an owning array of `element`, and whether each needs the array exclusively. What `push`, `unshift` and
 * `splice` are given is moved in; what `pop`, `shift` and `splice` return is the caller's; `at` and `reverse` lend.
 */
function methodsOf(array: string, element: string): Map<string, { node: Node, className: string, exclusive: boolean }>
{
    const taken: Node[] = [];
    for (let i = 0; i < rest; i++)
        taken.push({ name: `item${i}`, declaredType: { name: element } });
    const methods = new Map<string, { node: Node, className: string, exclusive: boolean }>();
    const add = (exclusive: boolean, node: Node) => methods.set(node['name'], { node, className: array, exclusive });
    add(true, method(array, 'push', taken));
    add(true, method(array, 'push1', taken));
    add(true, method(array, 'unshift', taken));
    add(true, method(array, 'pop', [], { type: element }));
    add(true, method(array, 'shift', [], { type: element }));
    add(true, method(array, 'splice', [{ name: 'start' }, { name: 'deleteCount' }, ...taken], { type: array }));
    add(true, method(array, 'reverse', [], { type: array, borrow: 'exclusive' }));
    add(false, method(array, 'at', [{ name: 'index' }], { type: element, borrow: 'readonly' }));
    // the methods taking a callback: which of its parameters it is lent elements through; what the call returns
    const calling = (name: string, elements: number[], returns?: { type: string, borrow?: 'exclusive' | 'readonly' }) =>
    {
        const node = method(array, name, [], returns);
        node['ownershipCallback'] = elements;
        add(name === 'sort', node);
    };
    for (const name of ['forEach', 'some', 'every', 'findIndex', 'map', 'flatMap'])
        calling(name, [0]);
    calling('reduce', [1]);
    calling('find', [0], { type: element, borrow: 'readonly' });
    // a borrowing array: it refers to elements of this one, so it is a reference into it
    calling('filter', [0], { type: array, borrow: 'readonly' });
    calling('sort', [0, 1], { type: array, borrow: 'exclusive' });
    return methods;
}

/** to call once the destructible classes are known: gives each its array class, and asks for the array's destructor */
export function addOwningArrays(classNodes: Node[], classes: Map<string, ClassInfo>): void
{
    for (const node of classNodes)
    {
        const element = node['name'] as string;
        if (!classes.get(element)?.sole || !node['ownershipDestroy'])
            continue;
        const name = `${element}[]`;
        classes.set(name, {
            copy: false, plain: false, fields: new Set(['length']), scalarFields: new Set(['length']), borrowFields: new Map(), constructorNode: undefined,
            fieldClasses: new Map(), methods: methodsOf(name, element), sole: true, hasDrop: false, cloneMethod: undefined, cloneable: classes.get(element)!.cloneable, owning: new Map(),
            storedParameters: new Set(), element,
        });
        node['ownershipDestroy'].array = true;
    }
}
