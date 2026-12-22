/**
 * The code of the runtime modules, kept across builds (`ModuleCache`): a build runs only the front end of a runtime module
 * (parse, imports, types: what the program's own modules need), and takes the rest, its IR and its text, from here.
 *
 * What a module's code depends on, besides its own source: the compiler, the extensions and how they are configured, and the
 * modules compiled before it (a module that names a class another module has not emitted yet declares it from registries
 * filled by name, so the order counts). The key holds all of it but the program's own modules: the runtime compiles the same
 * whatever the program, as long as the same runtime modules come before. `PSOT_VERIFY_MODULE_CACHE=1` compiles every module
 * anyway and fails when the cache holds something else for it.
 *
 * An entry is never stale (its key names everything it depends on), so nothing is invalidated. A cache that cannot be read or
 * written only costs the time it would have saved.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModuleCache, ModuleEffects, ModuleRecord } from '../compiler/module-scheduler.js';
import type { PhaseName } from '../pipeline/types.js';

// (`dist/shared` and `src/shared` are the same distance from the package root)
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultDirectory = path.join(packageRoot, 'build', 'module-cache');
const formatVersion = 2;

/** the compiler that runs: every file of the directory holding this one, by path, size and date */
function compilerIdentity(): string
{
    const hash = createHash('sha256');
    const compiled = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const files = (fs.readdirSync(compiled, { recursive: true }) as string[]).filter(name => name.endsWith('.js')).sort();
    for (const name of files)
    {
        const stat = fs.statSync(path.join(compiled, name));
        hash.update(`${name} ${stat.size} ${stat.mtimeMs}\n`);
    }
    return hash.digest('hex');
}

/** JSON that keeps what IR holds and JSON does not: `Map`s, and the numbers JSON has no notation for */
function encode(_key: string, value: unknown): unknown
{
    if (value instanceof Map)
        return { taggedMap: [...value] };
    if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0)))
        return { taggedNumber: Object.is(value, -0) ? '-0' : String(value) };
    return value;
}

function decode(_key: string, value: unknown): unknown
{
    if (value && typeof value === 'object' && !Array.isArray(value))
    {
        const tagged = value as { taggedMap?: [unknown, unknown][]; taggedNumber?: string };
        if (Array.isArray(tagged.taggedMap))
            return new Map(tagged.taggedMap);
        if (typeof tagged.taggedNumber === 'string')
            return tagged.taggedNumber === '-0' ? -0 : Number(tagged.taggedNumber);
    }
    return value;
}

interface Entry
{
    version: number;
    output: unknown;
    /** the output's text (`render`), as it was when stored */
    text: string;
    effects: ModuleEffects;
}

export interface DiskModuleCacheOptions
{
    /** the last phase that always runs (the code comes after) */
    resumesAfter: PhaseName;
    /** which modules are kept: they must compile the same whatever program imports them */
    handles: (modulePath: string) => boolean;
    /** the text of an output (`llvmSerialize`): kept with it, a build that writes the module unchanged reuses it */
    render: (output: unknown) => string | undefined;
    /** what else decides the code: target, extensions, configuration */
    configuration: string;
    directory?: string;
    /** compile every module anyway, and fail when the cache holds something else for it */
    verify?: boolean;
}

export class DiskModuleCache implements ModuleCache
{
    readonly resumesAfter: PhaseName;
    private readonly directory: string;
    private identity: string | undefined;
    private readonly sources = new Map<string, string>();
    private readonly texts = new WeakMap<object, string>();

    constructor(private readonly options: DiskModuleCacheOptions)
    {
        this.resumesAfter = options.resumesAfter;
        this.directory = options.directory ?? defaultDirectory;
    }

    handles(modulePath: string): boolean
    {
        return this.options.handles(modulePath);
    }

    /** the text `render` gave for `output` when it was stored or taken from the cache */
    textOf(output: object): string | undefined
    {
        return this.texts.get(output);
    }

    private sourceHash(modulePath: string): string | undefined
    {
        let known = this.sources.get(modulePath);
        if (known === undefined)
        {
            try
            {
                known = createHash('sha256').update(fs.readFileSync(modulePath)).digest('hex');
            }
            catch
            {
                return undefined;
            }
            this.sources.set(modulePath, known);
        }
        return known;
    }

    key(modulePath: string, modules: Map<string, ModuleRecord>): string | undefined
    {
        this.identity ??= compilerIdentity();
        const hash = createHash('sha256');
        hash.update(`${formatVersion}\n${this.identity}\n${this.options.configuration}\n${modulePath}\n`);
        // the cached modules compiled so far, in the order they came (this one among them)
        for (const loaded of modules.keys())
        {
            if (!this.handles(loaded))
                continue;
            const source = this.sourceHash(loaded);
            if (source === undefined)
                return undefined;
            hash.update(`${loaded} ${source}\n`);
        }
        return hash.digest('hex');
    }

    private entryPath(key: string): string
    {
        return path.join(this.directory, `${key}.json`);
    }

    private read(key: string): Entry | undefined
    {
        try
        {
            const entry = JSON.parse(fs.readFileSync(this.entryPath(key), 'utf8'), decode) as Entry;
            return entry.version === formatVersion ? entry : undefined;
        }
        catch
        {
            // not cached yet, or unreadable
            return undefined;
        }
    }

    load(key: string, _modulePath: string): { output: unknown; effects: ModuleEffects } | undefined
    {
        if (this.options.verify)
            return undefined;
        const entry = this.read(key);
        if (!entry || !entry.output || typeof entry.output !== 'object')
            return undefined;
        this.texts.set(entry.output, entry.text);
        return { output: entry.output, effects: entry.effects };
    }

    store(key: string, modulePath: string, output: unknown, effects: ModuleEffects): void
    {
        const text = this.options.render(output);
        if (text === undefined || !output || typeof output !== 'object')
            return;
        this.texts.set(output, text);
        if (this.options.verify)
        {
            const known = this.read(key);
            if (known && (known.text !== text || JSON.stringify(known.effects) !== JSON.stringify(JSON.parse(JSON.stringify(effects, encode), decode))))
                throw new Error(`The module cache holds other code for ${modulePath} (entry ${key}): its key misses something the code depends on`);
        }
        try
        {
            // written aside and moved into place: several compilations may run at once
            fs.mkdirSync(this.directory, { recursive: true });
            const entry: Entry = { version: formatVersion, output, text, effects };
            const partial = `${this.entryPath(key)}.${process.pid}`;
            fs.writeFileSync(partial, JSON.stringify(entry, encode));
            fs.renameSync(partial, this.entryPath(key));
        }
        catch
        {
            // read-only installation, full disk, ...
        }
    }
}
