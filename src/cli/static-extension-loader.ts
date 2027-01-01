/**
 * Extensions of a compiler that cannot load code at run time: the built-in ones, linked in and found by the name a
 * config file or `-e` gives them. Loading others at run time would replace `loadExtension`.
 */
import { BaseExtension } from '../extensions/base.js';
import { CoreStatementsExtension } from '../extensions/core-statements.js';
import { DecoratorsExtension } from '../extensions/decorators.js';
import { createLLVMExtension } from '../extensions/llvm.js';
import { LogicExtension } from '../extensions/logic.js';
import { MathExtension } from '../extensions/math.js';
import { TypeScriptExtension } from '../extensions/typescript.js';
import { WasmInteropExtension } from '../extensions/wasm-interop.js';
import { ExtensionLoader, type Extension, type ExtensionConfig, type ExtensionLoadResult } from '../core/extension-loader/extension-loader.js';
import { readFileSync } from 'node:fs';

/** the built-in extension a config file or `-e` names (the names of `exports` in package.json) */
export function builtinExtension(name: string): Extension<any> | undefined
{
    switch (name)
    {
        case 'compiler/base': return BaseExtension;
        case 'compiler/math': return MathExtension;
        case 'compiler/logic': return LogicExtension;
        case 'compiler/core-statements': return CoreStatementsExtension;
        case 'compiler/typescript': return TypeScriptExtension;
        case 'compiler/decorators': return DecoratorsExtension;
        case 'compiler/wasm-interop': return WasmInteropExtension;
        case 'compiler/llvm': return createLLVMExtension('full') as Extension<any>;
    }
    return undefined;
}

export class StaticExtensionLoader extends ExtensionLoader<any>
{
    async loadFromConfig(configPath: string): Promise<ExtensionLoadResult<any>[]>
    {
        const results: ExtensionLoadResult<any>[] = [];
        let config: ExtensionConfig<any>;
        try
        {
            config = JSON.parse(readFileSync(configPath, 'utf-8')) as ExtensionConfig<any>;
        }
        catch (error)
        {
            throw new Error(`Failed to load config from ${configPath}: ${error}`);
        }
        for (const name of config.extensions ?? [])
            results.push(await this.loadExtension(name));
        if (config.compiler)
            Object.assign(this.options, config.compiler);
        return results;
    }

    async loadFromCLI(extensionPaths: string[]): Promise<ExtensionLoadResult<any>[]>
    {
        const results: ExtensionLoadResult<any>[] = [];
        for (const name of extensionPaths)
            results.push(await this.loadExtension(name));
        return results;
    }

    /** throws for anything that is not built in: compiling without it would only fail further on */
    async loadExtension(name: string): Promise<ExtensionLoadResult<any>>
    {
        if (name === 'compiler/javascript')
            throw new Error(`The native compiler does not have the JavaScript target yet. Use the Node compiler (node dist/cli.js) for '-t compiler/javascript'.`);
        const extension = builtinExtension(name);
        if (!extension)
            throw new Error(`Cannot load the extension '${name}': the native compiler only has its built-in extensions. Use the Node compiler (node dist/cli.js) for others.`);
        this.registerExtension(extension);
        return { success: true, extension, path: name };
    }
}
