/** Finds the classes whose instances have exactly one owner, and says how the backend destroys and clones them. */
import { typeName, type Node, type Report } from './ast.js';
import type { ClassInfo } from './class-info.js';
import { isOwnedMap, mapValue } from './owned-map.js';

/** `T` for `T[]`, else the name itself */
const elementName = (name: string): string => name.endsWith('[]') ? name.slice(0, name.length - 2) : name;

/**
 * Marks the destructible classes: owned native classes with a `drop()` or a field holding an owned native class, and
 * the classes of those fields.
 */
export function findDestructible(classNodes: Node[], classes: Map<string, ClassInfo>, report: Report): void
{
    const owned = new Map(classNodes.filter(node => (node['modifiers']?.isOwned || isOwnedMap(node['name'])) && classes.get(node['name']) && !classes.get(node['name'])!.copy).map(node => [node['name'] as string, node]));
    /** imported classes keep what their module decided */
    const local = new Set(classNodes.map(node => node['name'] as string));
    const queue: string[] = [];
    for (const [name, node] of owned)
    {
        const info = classes.get(name)!;
        info.hasDrop = (node['methods'] as Node[]).some(method => method['name'] === 'drop' && !method['static']);
        // (a field `T[]` is owned as a field `T` is: it makes `T` destructible, and so its array an owning one)
        info.owning = new Map([...info.fieldClasses].filter(([, className]) => owned.has(elementName(className)) || !local.has(className) && !!classes.get(className)?.sole));
        if (isOwnedMap(name))
        {
            // its arrays are its own business: the values have one owner each, and `discard` destroys them
            info.owning = new Map();
            const value = mapValue(node);
            if (value !== undefined && owned.has(value))
            {
                queue.push(value);
                node['ownershipDiscard'] = value;
            }
        }
        if (info.hasDrop || info.owning.size)
            queue.push(name);
    }
    const extended = new Set(classNodes.map(node => node['extends']?.name ?? node['extends']));
    for (const name of queue)
    {
        const info = classes.get(name)!;
        if (info.sole || !owned.has(name))
            continue;
        info.sole = true;
        for (const field of info.owning.values())
            queue.push(elementName(field));

        const node = owned.get(name)!;
        if (node['extends'] || extended.has(name))
            report(`A class with drop() or owned fields cannot take part in inheritance yet ('${name}')`, node['loc']);
        for (const method of node['methods'] as Node[])
        {
            const returns = method['returnType'];
            if (method['name'] === 'drop' && !method['static'] && (method['parameters'].length || method['isAsync'] || returns && returns.name !== 'void'))
                report(`'${name}.drop' must take no parameter and return nothing`, method['loc'] ?? node['loc']);
        }
        const clone = info.cloneMethod;
        if (clone && (clone['parameters'].length || clone['isAsync'] || typeName(clone['returnType']) !== name))
            report(`'${name}.clone' must take no parameter and be declared to return a '${name}'`, clone['loc'] ?? node['loc']);
    }

    // a class is cloned by its own clone(), or field by field when it has no drop() and its owned fields can be cloned
    const cannot = new Set([...classes].filter(([name, info]) => !local.has(name) && !info.cloneable).map(([name]) => name));
    let changed = true;
    while (changed)
    {
        changed = false;
        for (const [name, info] of classes)
            if (local.has(name) && (info.sole || info.plain) && !cannot.has(name) && !info.cloneMethod && (info.plain || info.hasDrop || info.borrowFields.size || [...info.owning.values()].some(field => cannot.has(elementName(field)))))
            {
                cannot.add(name);
                changed = true;
            }
    }
    for (const [name, info] of classes)
        // a plain object is never just `free`d: its property tables go with it
        if (owned.has(name) && (info.sole || info.plain))
        {
            info.cloneable = !cannot.has(name);
            const fields = [...info.owning].map(([field, className]) => ({ name: field, className }));
            // the backend writes the destructor, and `__clone`, from this
            owned.get(name)!['ownershipDestroy'] = { drop: info.hasDrop, fields, ...(info.cloneable ? { clone: info.cloneMethod ? 'method' : 'fields' } : {}) };
        }
}
