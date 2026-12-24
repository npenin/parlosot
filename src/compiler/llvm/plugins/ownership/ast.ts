/** The few things about the AST that the ownership passes share. */
export type Node = Record<string, any>;
export type Report = (message: string, loc: any) => void;

/** not part of the code: positions, types, operator declarations and the contexts inference hangs on nodes */
const skippedKeys = new Set(['loc', 'declaredType', 'returnType', 'overloads', 'generic', 'types', 'implements', 'inferenceContext', 'castType']);

/** the AST nodes directly under `node` */
export function childrenOf(node: Node): Node[]
{
    const children: Node[] = [];
    const add = (value: unknown) =>
    {
        if (Array.isArray(value))
            value.forEach(add);
        else if (value && typeof value === 'object')
            children.push(value as Node);
    };
    // `constructor` is also a property of every object: `Object.keys` only gives the one a node owns
    for (const key of Object.keys(node))
        if (!skippedKeys.has(key))
            add(node[key]);
    return children;
}

export const isIdentifier = (node: Node | undefined) => node?.['type'] === 'param';
export const memberName = (member: Node | undefined): string => member?.['value'] ?? member?.['name'];
export const typeName = (type: Node | undefined): string | undefined =>
{
    const named: string | undefined = type?.['name'];
    if (named !== undefined)
        return named;
    // (through a `string` local: natively `replace` is not among the methods found on an `any`)
    const struct: string | undefined = type?.['native']?.to?.name;
    // (not `struct?.replace(..)`: with a regex the call becomes the RegExp's, which does not stop at an absent text)
    if (struct === undefined)
        return undefined;
    return struct.replace(/^class\./, '');
};

export function visit(node: Node, enter: (node: Node) => void, seen: Set<object> = new Set()): void
{
    if (seen.has(node))
        return;
    seen.add(node);
    enter(node);
    for (const child of childrenOf(node))
        visit(child, enter, seen);
}

export function isFunction(node: Node): boolean
{
    return !!node['parameters'] && !!node['body'];
}

export function isBorrow(node: Node | undefined): boolean
{
    return node?.['type'] === 'unary' && (node['operator'] === 'borrow' || node['operator'] === 'borrow readonly');
}

/** `a.b.c` -> `a` */
export function rootOf(node: Node): Node
{
    while (node['type'] === 'member')
        node = node['source'];
    return node;
}

/** `this.name` */
export function thisField(node: Node | undefined): string | undefined
{
    return node?.['type'] === 'member' && node['source']?.name === 'this' ? node['member']?.value ?? node['member']?.name : undefined;
}

/** the class `new C(...)` makes an instance of; `undefined` for any other expression */
export function createdClass(node: Node | undefined): string | undefined
{
    if (node?.['type'] !== 'instantiate')
        return undefined;
    const method = node['callExpression']?.method;
    return method?.name ?? method?.value;
}

/** `a` in the call `a.m(...)` */
export function receiverOf(call: Node): Node | undefined
{
    const method = call['method'];
    return call['source'] ?? (method?.type === 'member' ? method['source'] : undefined);
}
