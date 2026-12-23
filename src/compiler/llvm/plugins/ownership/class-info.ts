/** What the ownership checks know of a class, as read from its declaration. */
import { typeName, type Node } from './ast.js';

/** `exclusive`: the body changes `this` */
export type Method = { node: Node, className: string, exclusive: boolean };

export type ClassInfo = {
    copy: boolean;
    /** not `native`: the instance is a `JSObject` */
    plain: boolean;
    fields: Set<string>;
    scalarFields: Set<string>;
    /** the fields holding a borrow; a class with some makes values that depend on what they were built from */
    borrowFields: Map<string, { exclusive: boolean, className: string }>;
    constructorNode: Node | undefined;
    /** the other fields holding an object, with its class */
    fieldClasses: Map<string, string>;
    /** the methods known to borrow `this` and nothing more */
    methods: Map<string, Method>;
    /** destructible: instances have exactly one owner, and are destroyed with their owned fields */
    sole: boolean;
    hasDrop: boolean;
    /** the class's own `clone()` */
    cloneMethod: Node | undefined;
    /** destructible, and `__clone` can be written for it */
    cloneable: boolean;
    /** the fields whose object belongs to the instance, with its class */
    owning: Map<string, string>;
    /** the constructor parameters that end up in a borrow field */
    storedParameters: Set<string>;
    /** an owning array (`T[]` of a destructible `T`): the class of what it holds */
    element?: string | undefined;
};

/** field types whose value cannot point into the instance that holds it */
const scalarTypes = new Set(['i1', 'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'f32', 'f64', 'float', 'double', 'number', 'boolean']);

export function isScalar(type: Node | undefined): boolean
{
    // `i32` is declared as a native type wrapping its machine kind; `number` and `boolean` by name
    return scalarTypes.has((type?.['kind'] === 'native' ? type['native']?.kind : type?.['name']) as string);
}

/**
 * The fields holding an object, with its class. Kept on the class as its own module first read them: by the time another
 * module reads it, the types are those of the backend, where a `T[]` no longer says what it holds
 */
function fieldClassesOf(node: Node): [string, string][]
{
    if (!node['ownershipFields'])
        node['ownershipFields'] = node['properties'].filter((p: Node) => !p['static'] && !p['borrow'] && typeName(p['type'])).map((p: Node) => [p['name'], typeName(p['type'])!]);
    return node['ownershipFields'];
}

export function classInfo(node: Node): ClassInfo
{
    return {
        copy: !!node['modifiers'].isCopy,
        plain: !node['modifiers'].isNative,
        fields: new Set(node['properties'].filter((p: Node) => !p['static']).map((p: Node) => p['name'])),
        scalarFields: new Set(node['properties'].filter((p: Node) => !p['static'] && isScalar(p['type'])).map((p: Node) => p['name'])),
        borrowFields: new Map(node['properties'].filter((p: Node) => p['borrow']).map((p: Node) => [p['name'], { exclusive: p['borrow'] === 'exclusive', className: typeName(p['type'])! }])),
        fieldClasses: new Map(fieldClassesOf(node)),
        methods: new Map(),
        sole: false,
        hasDrop: false,
        cloneMethod: node['methods'].find((method: Node) => method['name'] === 'clone' && !method['static']),
        cloneable: false,
        owning: new Map(),
        constructorNode: Object.hasOwn(node, 'constructor') ? node.constructor as unknown as Node | undefined : undefined,
        storedParameters: new Set(),
    };
}

/** the class a declared type names, when the checks know it */
export function classNameOf(classes: Map<string, ClassInfo>, type: Node | undefined): string | undefined
{
    const name = typeName(type);
    return name !== undefined && classes.has(name) ? name : undefined;
}

/** whether instances of the class have exactly one owner */
export function isSole(classes: Map<string, ClassInfo>, className: string | undefined): boolean
{
    return className !== undefined && !!classes.get(className)?.sole;
}
