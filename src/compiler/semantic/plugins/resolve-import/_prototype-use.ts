/** the module tables of the programs that can reach the prototype of a built-in */
const naming = new WeakSet<object>();

/**
 * A module of the program whose modules are in the table `modules` can reach the prototype of a built-in, and may change it. Every module of a program is searched
 * in the phase that finds imports, which ends before the first one is inferred: from there on the answer of `namesPrototype` is final.
 */
export function notePrototypeUse(modules: object | undefined): void
{
    if (modules)
        naming.add(modules);
}

export function namesPrototype(modules: object | undefined): boolean
{
    return !!modules && naming.has(modules);
}

/** what the modules of a program do that can lead to another iterator for a built-in value (`ReplacedMethods.iteratorUse`) */
const iteratorUses = new WeakMap<object, number>();

export function noteIteratorUse(modules: object | undefined, uses: number): void
{
    if (modules)
        iteratorUses.set(modules, (iteratorUses.get(modules) ?? 0) | uses);
}

export function iteratorUsesOf(modules: object | undefined): number
{
    return modules ? iteratorUses.get(modules) ?? 0 : 0;
}
