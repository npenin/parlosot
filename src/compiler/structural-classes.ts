import { templateOf } from './runtime-classes.js';

/**
 * The native classes an object type (`{ has(name: string): boolean }`) can hold: the runtime knows their members by name (the member table
 * registered for their tag, or the methods `any` has on arrays and strings). The extension that provides the runtime says which; the backend
 * refuses any other.
 */
const holdable = new Set<string>();

export function registerStructuralClass(className: string): void
{
    holdable.add(className);
}

/** `structName`: the LLVM struct of an instance (`class.Map$String$box`) */
export function isStructuralClass(structName: string): boolean
{
    return holdable.has(templateOf(structName.replace(/^class\./, '')));
}
