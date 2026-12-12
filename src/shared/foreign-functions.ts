import { persistentStringSet, registerCompilationState, registerPersistentState, setState } from '../pipeline/compilation-state.js';
/**
 * The symbols defined outside the program (a `native function` without a body, a `lib:` import). A function passed to
 * one of them is given as a C function pointer, not as a closure.
 */
export const foreignFunctions = new Set<string>();

// a process compiling several programs puts these back between them (`compilation-state.ts`)
registerCompilationState(setState(foreignFunctions));
// a module's code taken from the cache adds again the functions its emit found (`ModuleCache`)
registerPersistentState(persistentStringSet('foreign-functions', foreignFunctions));
