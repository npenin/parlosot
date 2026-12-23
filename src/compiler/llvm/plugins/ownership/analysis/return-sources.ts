/** Tells what the reference returned by a function with a `borrow` return type may point into. */
import type { Node } from '../ast.js';

/**
 * The parameters a function's returned reference may point into: the `borrow(...)` list, or the only `borrow`
 * parameter. A string says why it cannot be told.
 */
export function returnSources(fn: Node): string[] | string
{
    const borrowed: string[] = (fn['parameters'] as Node[]).filter(parameter => parameter['borrow']).map(parameter => parameter['name']);
    // a method borrows `this` as well
    if ('visibility' in fn && !fn['static'])
        borrowed.unshift('this');
    const listed: string[] | undefined = fn['returnBorrow'].from;
    if (!listed)
        return borrowed.length === 1 ? borrowed : `Cannot tell what '${fn['name']}' returns a borrow of: write 'borrow(<parameters>)' (it has ${borrowed.length} candidates)`;
    const unknown = listed.find(name => !borrowed.includes(name));
    if (unknown !== undefined)
        return unknown === 'static'
            ? `'borrow(${unknown})' is not supported yet`
            : `'borrow(${unknown})': '${unknown}' is not a borrow parameter of '${fn['name']}'`;
    return listed.length ? listed : `'borrow()' needs at least one parameter`;
}
