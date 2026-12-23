/** Tells which functions and methods the checks follow when they are called. */
import type { Node } from './ast.js';
import type { ClassInfo, Method } from './class-info.js';
import { isOwnedMap, mapMethods } from './owned-map.js';

/**
 * The methods whose calls are followed: owned instance methods of classes without inheritance, not overloaded.
 */
export function collectMethods(classNodes: Node[], classes: Map<string, ClassInfo>, checked: Set<Node>): Map<Node, Method>
{
    const extended = new Set(classNodes.map(node => node['extends']?.name ?? node['extends']));
    const result = new Map<Node, Method>();
    for (const node of classNodes)
    {
        const info = classes.get(node['name']);
        // trusted: known without being checked
        if (info && isOwnedMap(node['name']))
            for (const fn of node['methods'] as Node[])
                if (Object.hasOwn(mapMethods, fn['name']))
                    info.methods.set(fn['name'], { node: fn, className: node['name'], exclusive: mapMethods[fn['name']]! });
        if (!info || node['extends'] || extended.has(node['name']))
            continue;
        for (const fn of node['methods'] as Node[])
            if (checked.has(fn) && !fn['static'] && !fn['isAsync'] && fn['body'] && (node['methods'] as Node[]).filter(other => other['name'] === fn['name']).length === 1)
            {
                const method = { node: fn, className: node['name'], exclusive: false };
                info.methods.set(fn['name'], method);
                result.set(fn, method);
            }
    }
    return result;
}

/** whether its ownership of arguments and results is known: checked here, or trusted */
export function isFollowed(checked: Set<Node>, callee: Node): boolean
{
    return checked.has(callee) || !!callee['ownershipTrusted'];
}
