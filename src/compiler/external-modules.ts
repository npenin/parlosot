import path from 'node:path';
import { CompilationTarget } from './types.js';
import { isStandardLibrary } from './llvm/plugins/stdlib-handler.js';

/**
 * Whether `importPath` names a module the JavaScript output imports as is, instead of one the compiler loads and compiles:
 * a host module (`node:path`) or a package (`vscode`, `vscode-languageclient/node.js`, `@scope/name`), which the JavaScript
 * runtime resolves. Its exports are untyped. Relative, absolute and `file:` paths, standard libraries (`std:libc`) and C header
 * modules (`lib:name`) are always compiled. Other targets compile every import.
 */
export function isExternalModule(importPath: string, options: unknown): boolean
{
    if (!options || typeof options !== 'object' || !('target' in options) || options.target !== CompilationTarget.JavaScript)
        return false;
    if (importPath.startsWith('node:'))
        return true;
    return !importPath.startsWith('.')
        && !path.isAbsolute(importPath)
        && !importPath.startsWith('file:')
        && !importPath.startsWith('lib:')
        && !isStandardLibrary(importPath);
}
