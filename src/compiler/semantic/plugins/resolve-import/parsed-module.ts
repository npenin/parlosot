import type { ParsedModuleHook } from '../../../module-scheduler.js';
import { bindTypeParams } from '../type-inference/_bind-type-params.js';
import { qualifyOwnClasses } from './_qualify-classes.js';

/** Gives the names of a module that was just parsed their meaning, before any phase or other module reads them. */
export const nameParsedModule: ParsedModuleHook = (modulePath, program, modules) =>
{
    // a type parameter is bound first: one named like a class of the module is not renamed with it
    bindTypeParams(program);
    // a class has a name of its own in the whole compilation (two modules may declare `Node`)
    qualifyOwnClasses(program, modulePath, modules);
};
