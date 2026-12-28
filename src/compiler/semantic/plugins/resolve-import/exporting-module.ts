import path from 'node:path';
import { ModuleScheduler } from '../../../module-scheduler.js';
import { CompilationTarget, type CompilationOptions } from '../../../types.js';
import type { Program } from '../../../../parser/statements/index.js';
import { reexportImportedNames } from './imported-exports.js';

/**
 * The program of the module at `resolvedPath`, to read what it exports. In an import cycle, a module that another one re-exports may not be
 * parsed when a module of the cycle asks for one of its names: it is parsed here, as the names it exports are only known then.
 */
export function exportingModule(resolvedPath: string, options: CompilationOptions<any>): { program: Program; dir: string } | undefined
{
    const program = ModuleScheduler.of(options).advance(resolvedPath, 'parse', options).output?.program;
    if (!program)
        return undefined;
    if (options.target !== CompilationTarget.JavaScript)
        reexportImportedNames(program);
    return { program, dir: path.dirname(resolvedPath) };
}
