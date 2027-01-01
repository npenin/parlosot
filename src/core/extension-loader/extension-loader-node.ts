/**
 * Node-only extension loading: reads config files and `import()`s extension modules at run time.
 * Not part of the self-hosted compiler: a native build links its extensions statically.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { ExtensionLoader, type Extension, type ExtensionConfig, type ExtensionLoadResult } from './extension-loader.js';

export class DynamicExtensionLoader<TType> extends ExtensionLoader<TType>
{
    private readonly searchPaths: string[];

    constructor(baseDir: string = process.cwd())
    {
        super(baseDir);
        this.searchPaths = [
            path.join(baseDir, 'extensions'),
            path.join(baseDir, 'node_modules'),
            path.join(baseDir, 'plugins'),
        ];
    }

    /**
     * Add a search path for extensions.
     */
    addSearchPath(searchPath: string): void
    {
        this.searchPaths.push(path.resolve(this.baseDir, searchPath));
    }

    /**
     * Load extensions from a configuration file.
     */
    async loadFromConfig(configPath: string): Promise<ExtensionLoadResult<TType>[]>
    {
        const results: ExtensionLoadResult<TType>[] = [];

        try
        {
            const configContent = await fs.readFile(configPath, 'utf-8');
            const config: ExtensionConfig<TType> = JSON.parse(configContent);

            // Load inline extensions
            if (config.inlineExtensions)
            {
                for (const ext of config.inlineExtensions)
                {
                    this.registerExtension(ext);
                    results.push({
                        success: true,
                        extension: ext
                    });
                }
            }

            // Add custom search paths
            if (config.searchPaths)
            {
                for (const sp of config.searchPaths)
                {
                    this.addSearchPath(sp);
                }
            }

            // Load extensions from paths
            if (config.extensions)
            {
                for (const extPath of config.extensions)
                {
                    const result = await this.loadExtension(extPath);
                    results.push(result);
                }
            }

            if (config.compiler)
                Object.assign(this.options, config.compiler);

        } catch (error)
        {
            results.push({
                success: false,
                error: `Failed to load config from ${configPath}: ${error}`,
                path: configPath
            });
        }

        return results;
    }

    /**
     * Load extensions from CLI arguments.
     */
    async loadFromCLI(extensionPaths: string[]): Promise<ExtensionLoadResult<TType>[]>
    {
        const results: ExtensionLoadResult<TType>[] = [];

        for (const extPath of extensionPaths)
        {
            const result = await this.loadExtension(extPath);
            results.push(result);
        }

        return results;
    }

    /**
     * Load a single extension from a path.
     */
    async loadExtension(extensionPath: string): Promise<ExtensionLoadResult<TType>>
    {
        // Try to resolve the extension path
        const resolvedPath = await this.resolveExtensionPath(extensionPath);

        if (!resolvedPath)
        {
            return {
                success: false,
                error: `Extension not found: ${extensionPath}`,
                path: extensionPath
            };
        }

        try
        {
            // Dynamic import
            const module = await import(resolvedPath);

            // Look for default export or named exports
            let extension: Extension<TType> | undefined;

            if (module.default)
            {
                extension = this.instantiate(module.default);
            } else if (module.extension)
            {
                extension = this.instantiate(module.extension);
            } else
            {
                // Try to find any exported extension
                for (const key of Object.keys(module))
                {
                    const value = module[key];
                    if (this.isExtensionImportable(value))
                    {
                        extension = this.instantiate(value);
                        break;
                    }
                }
            }

            if (!extension)
            {
                return {
                    success: false,
                    error: `No valid extension found in module: ${extensionPath}`,
                    path: resolvedPath
                };
            }

            this.registerExtension(extension);

            return {
                success: true,
                extension,
                path: resolvedPath
            };

        } catch (error)
        {
            return {
                success: false,
                error: `Failed to load extension: ${error}`,
                path: resolvedPath
            };
        }
    }
    instantiate(value: any): Extension<TType> | undefined
    {
        if (this.isExtension(value))
            return value;

        if (typeof value === 'function')
        {
            return new value();
        }
    }

    /**
     * Resolve an extension path.
     */
    private async resolveExtensionPath(extensionPath: string): Promise<string | null>
    {
        // Check if it's an absolute path
        if (path.isAbsolute(extensionPath))
        {
            if (await this.fileExists(extensionPath))
            {
                return extensionPath;
            }
            return null;
        }

        // Try to import as a package export directly (e.g., "compiler/full")
        if (extensionPath.includes('/') && !extensionPath.startsWith('.'))
        {
            try
            {
                // If it's a package export, just return it as-is
                // and let the import statement handle it
                return extensionPath;
            } catch
            {
                // Fall through to other resolution methods
            }
        }

        // Check if it's a relative path from base dir
        const relativePath = path.resolve(this.baseDir, extensionPath);
        if (await this.fileExists(relativePath))
        {
            return relativePath;
        }

        // Search in search paths
        for (const searchPath of this.searchPaths)
        {
            const fullPath = path.join(searchPath, extensionPath);
            if (await this.fileExists(fullPath))
            {
                return fullPath;
            }

            // Try with .js extension
            if (await this.fileExists(fullPath + '.js'))
            {
                return fullPath + '.js';
            }

            // Try as a package (index.js)
            const indexPath = path.join(fullPath, 'index.js');
            if (await this.fileExists(indexPath))
            {
                return indexPath;
            }
        }

        return null;
    }

    private async fileExists(filePath: string): Promise<boolean>
    {
        try
        {
            await fs.access(filePath);
            return true;
        } catch
        {
            return false;
        }
    }

    private isExtensionImportable(value: any): boolean
    {
        return this.isExtension(value) || typeof value == 'function';
    }

}
