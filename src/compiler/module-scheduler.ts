import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { StringCursor } from '../parser/parser.js';
import type { Program } from '../parser/statements/index.js';
import
{
    augmentResults,
    DefaultPipelineContext,
    PipelineRunner,
    registerModuleDependencies,
    type ModuleDependencies,
    type PhaseName,
    type PipelineRunResult,
} from '../pipeline/index.js';
import { enterModuleCounters, exitModuleCounters, type ModuleCounters } from '../pipeline/module-counters.js';
import { persistentChanges, replayPersistentChanges, snapshotPersistentState } from '../pipeline/compilation-state.js';
import { CompilationTarget, type CompilationOptions } from './types.js';
import { isExternalModule } from './external-modules.js';
import type { CompiledModuleInfo, ImportInfo } from './semantic/plugins/resolve-import/root.js';

/** what a module imports at runtime (as opposed to only for its types) */
export function hasRuntimeImport(importInfo: ImportInfo): boolean
{
    return importInfo.imports.length === 0 || importInfo.imports.some(specifier => !specifier.typeOnly);
}

/** a step on a parsed module: its path, its program and the module table of the compilation */
export type ParsedModuleHook = (modulePath: string, program: Program, modules: object, target: CompilationTarget | null | undefined, options: object) => void;

export type ModuleRecord<TNative = any> = PipelineRunResult<CompiledModuleInfo<TNative>>;

/** what a module's late phases did besides its output: done again when their result comes from a `ModuleCache` */
export interface ModuleEffects
{
    /** the modules the phases loaded, and how far */
    loads: [string, 'parse' | 'last'][];
    /** the module's imports after the phases (they may add some) */
    imports: unknown;
    /** what the phases added to the persistent state (`persistentChanges`) */
    state: Record<string, unknown>;
}

/**
 * Keeps the result of the late phases of modules (from the phase after `resumesAfter` to the last: the code), so that a
 * later compilation runs only the phases before. The key must name everything that decides that result.
 */
export interface ModuleCache
{
    /** the last phase that always runs */
    readonly resumesAfter: PhaseName;
    /** whether the late phases of `modulePath` are cached */
    handles(modulePath: string): boolean;
    /** the key of the late phases of `modulePath`, once the phases up to `resumesAfter` ran; `undefined`: not cached this time */
    key(modulePath: string, modules: Map<string, ModuleRecord>): string | undefined;
    load(key: string, modulePath: string): { output: unknown; effects: ModuleEffects } | undefined;
    store(key: string, modulePath: string, output: unknown, effects: ModuleEffects): void;
}

/** a module that is not a file (`std:libc`): the record it has instead of a parsed program */
export interface VirtualModuleProvider
{
    handles(modulePath: string): boolean;
    create(modulePath: string, options: CompilationOptions<any>): ModuleRecord;
}

/**
 * Owns the modules of one compilation (the `compiledModules` table) and advances them through the phases.
 *
 * A module is a record that is created, parsed and then advanced phase by phase, on demand:
 * - `advance(path, 'parse')` is a parse-only load: it always returns a real program, whatever the importer is doing;
 * - `advance(path, phase)` runs the phases the module has not executed yet, up to `phase`;
 * - before a phase that declares `imports` runs on a module (see `PipelinePhaseConfig`), the runner asks the
 *   scheduler to bring the runtime imports of that module to the declared phase.
 * A module that is already running a pipeline is never started again: an import cycle is tolerated, not waited for.
 *
 * The scheduler knows no phase name: phases and their requirements come from the extensions.
 */
export class ModuleScheduler<TNative = any> implements ModuleDependencies
{
    private static readonly virtualModules: VirtualModuleProvider[] = [];

    /** registers a provider of modules that are not files */
    public static registerVirtualModules(provider: VirtualModuleProvider): void
    {
        ModuleScheduler.virtualModules.push(provider);
    }

    private static readonly parsedHooks: ParsedModuleHook[] = [];

    /**
     * registers a step that runs on every module right after it is parsed, before any phase sees it.
     * It runs again when another compilation adopts the module (`adoptFrom`), on the same program: it must allow that.
     */
    public static registerParsedHook(hook: ParsedModuleHook): void
    {
        ModuleScheduler.parsedHooks.push(hook);
    }

    private static readonly schedulers = new WeakMap<object, ModuleScheduler>();

    /** the scheduler of the module table of `options` (created on first use) */
    public static of<TNative>(options: CompilationOptions<TNative>): ModuleScheduler<TNative>
    {
        options.compiledModules ??= new Map();
        let scheduler = ModuleScheduler.schedulers.get(options.compiledModules);
        if (!scheduler)
        {
            scheduler = new ModuleScheduler(options.compiledModules);
            ModuleScheduler.schedulers.set(options.compiledModules, scheduler);
            registerModuleDependencies(options.compiledModules, scheduler);
        }
        return scheduler;
    }

    private readonly running = new Set<string>();
    /** what each module numbered so far (labels, temporaries): a module counts on from where its earlier phases stopped */
    private readonly counters = new Map<string, ModuleCounters>();
    /** the modules whose phases are running, innermost last */
    private readonly active: string[] = [];
    /** the other modules each module's phases brought in, and how far (`'parse'`, or `'last'` for every phase) */
    private readonly loads = new Map<string, Map<string, 'parse' | 'last'>>();
    /** where modules compiled once for several programs are taken from (`adoptFrom`) */
    private source: ModuleScheduler<TNative> | undefined;
    /** the options of the compilation, with their phases: a lookup that has none (a lazy declaration) advances modules with these */
    private fullOptions: CompilationOptions<TNative> | undefined;

    private constructor(private readonly modules: Map<string, ModuleRecord<TNative>>) { }

    enter(modulePath: string): boolean
    {
        if (this.running.has(modulePath))
            return false;
        this.running.add(modulePath);
        return true;
    }

    exit(modulePath: string): void
    {
        this.running.delete(modulePath);
    }

    isRunning(modulePath: string): boolean
    {
        return this.running.has(modulePath);
    }

    satisfyImports(modulePath: string, phase: PhaseName | 'last', options: CompilationOptions<TNative>): PipelineRunResult | undefined
    {
        const imports = this.modules.get(modulePath)?.output?.imports;
        if (!imports)
            return undefined;

        let failure: PipelineRunResult | undefined;
        for (const info of Object.values(imports))
        {
            if (isExternalModule(info.importPath, options))
                continue;
            if (info.resolvedPath === modulePath || !hasRuntimeImport(info) || this.running.has(info.resolvedPath))
                continue;
            const dependency = this.advance(info.resolvedPath, phase, options);
            if (!dependency.success)
            {
                failure ??= { success: false, canContinue: dependency.canContinue, diagnostics: [], executedPhases: {} };
                augmentResults(failure, dependency);
            }
        }
        return failure;
    }

    /**
     * Brings the module `modulePath` to `target` (`'last'`: the last phase of the compilation), loading it first if needed.
     * Returns the module's record (its `output` is the `CompiledModuleInfo`).
     */
    advance(modulePath: string, target: PhaseName | 'last', options: CompilationOptions<TNative>): ModuleRecord<TNative>
    {
        options = this.withPhases(options);
        const loader = this.active[this.active.length - 1];
        if (loader !== undefined && loader !== modulePath)
            this.noteLoad(loader, modulePath, target === 'parse' ? 'parse' : 'last');
        const record = this.modules.get(modulePath)
            ?? (target === 'parse' ? undefined : this.adopt(modulePath, options))
            ?? this.load(modulePath, options);

        // a module may be known without having been parsed (a record registered by a compile or a language service run)
        if (!record.executedPhases.parse && !this.running.has(modulePath) && record.success && !ModuleScheduler.isVirtual(modulePath, options))
            this.parse(modulePath, record, options);

        if (target === 'parse' || !record.success || !record.output?.program || this.running.has(modulePath) || ModuleScheduler.isVirtual(modulePath, options))
            return record;

        const all = (options.allPhases ?? options.phases ?? []).filter(phase => phase !== 'parse');
        const until = target === 'last' ? all.length - 1 : all.indexOf(target);
        const remaining = all.slice(0, until + 1).filter(phase => !(phase in record.executedPhases));
        if (!remaining.length || !record.output)
            return record;

        // the file given to the compiler, when it is a `.js` script, runs its top-level statements as the program (no `main` needed)
        const isScript = options.isScript !== false && modulePath.endsWith('.js') && !!options.source && resolvePath(options.source) === modulePath;
        const run = (phases: PhaseName[], artifact: unknown) => this.inModule(modulePath, () => new PipelineRunner({
            ...options,
            isScript,
            phases,
            allPhases: all,
            source: modulePath,
            compiledModules: this.modules,
        }).run(artifact, record as never, true));

        // the late phases of a cached module are taken from the cache (`registerModuleCache`)
        const cache = ModuleScheduler.cache;
        const late = cache && until === all.length - 1 && cache.handles(modulePath) ? all.slice(all.indexOf(cache.resumesAfter as never) + 1) : [];
        let result: PipelineRunResult;
        if (late.length && late.every(phase => remaining.includes(phase)))
        {
            const early = remaining.filter(phase => !late.includes(phase));
            const front = early.length ? run(early, record.output.program) : { success: true, output: record.output.program } as PipelineRunResult;
            result = front.success && record.success ? this.lateFromCache(cache!, modulePath, record, late, () => run(late, front.output ?? record.output!.program)) : front;
        }
        else
            result = run(remaining, record.output.program);

        const generated = result.output;
        if (result.success && record.output)
        {
            if (remaining.includes('emit') && generated !== undefined)
                record.output.generated = generated;
            if (remaining.includes('emit') && generated && typeof generated === 'object' && 'kind' in generated && generated.kind === 'module')
                record.output.ir = generated;
            record.output.lastPhase = (record as unknown as DefaultPipelineContext<PhaseName>).currentPhase;
        }
        return record;
    }

    private static cache: ModuleCache | undefined;

    /** where the late phases of modules are kept between compilations; `undefined`: nowhere */
    public static registerModuleCache(cache: ModuleCache | undefined): void
    {
        ModuleScheduler.cache = cache;
    }

    /**
     * Runs the late phases of `modulePath` (`runLate`), or takes their result from the cache. What the phases did beyond the
     * module's output is kept with it and done again on a hit: the modules they loaded, what they added to the module's
     * imports, and what they added to the persistent state (`compilation-state.ts`).
     */
    private lateFromCache(cache: ModuleCache, modulePath: string, record: ModuleRecord<TNative>, late: PhaseName[], runLate: () => PipelineRunResult): PipelineRunResult
    {
        const key = cache.key(modulePath, this.modules);
        const cached = key === undefined ? undefined : cache.load(key, modulePath);
        if (cached)
        {
            const context = record as unknown as DefaultPipelineContext<PhaseName>;
            const executed: { [key: string]: unknown } = { ...context.executedPhases };
            for (const phase of late)
                executed[phase] = new DefaultPipelineContext(phase, {});
            (context as unknown as { executedPhases: unknown }).executedPhases = executed;
            context.currentPhase = late[late.length - 1]!;
            record.output!.imports = cached.effects.imports as CompiledModuleInfo<TNative>['imports'];
            replayPersistentChanges(cached.effects.state);
            for (const [dependency, depth] of cached.effects.loads)
            {
                this.noteLoad(modulePath, dependency, depth);
                const loaded = this.inModule(modulePath, () => this.advance(dependency, depth, this.fullOptions!));
                if (!loaded.success)
                    augmentResults(record, loaded);
            }
            return { success: record.success, canContinue: true, output: cached.output, diagnostics: [], executedPhases: context.executedPhases };
        }

        const loadsBefore = new Map(this.loads.get(modulePath));
        const stateBefore = snapshotPersistentState();
        const result = runLate();
        if (key !== undefined && result.success && record.success && result.output !== undefined)
        {
            const loads: [string, 'parse' | 'last'][] = [];
            for (const [dependency, depth] of this.loads.get(modulePath) ?? [])
                if (loadsBefore.get(dependency) !== depth)
                    loads.push([dependency, depth]);
            cache.store(key, modulePath, result.output, { loads, imports: record.output!.imports, state: persistentChanges(stateBefore) });
        }
        return result;
    }

    /** runs `step` with the counters of `modulePath` (see `module-counters.ts`), as the module that loads what it asks for */
    private inModule<T>(modulePath: string, step: () => T): T
    {
        let counters = this.counters.get(modulePath);
        if (!counters)
            this.counters.set(modulePath, counters = new Map());
        enterModuleCounters(counters);
        this.active.push(modulePath);
        try
        {
            return step();
        }
        finally
        {
            this.active.pop();
            exitModuleCounters(counters);
        }
    }

    private noteLoad(loader: string, modulePath: string, depth: 'parse' | 'last'): void
    {
        let loaded = this.loads.get(loader);
        if (!loaded)
            this.loads.set(loader, loaded = new Map());
        if (loaded.get(modulePath) !== 'last')
            loaded.set(modulePath, depth);
    }

    /**
     * The modules of this compilation are taken from `source` when it compiled them through every phase: they are not
     * compiled again. A process that compiles several programs compiles the modules they share once (`CompileSession`).
     * Such a module must compile the same whatever program imports it, and the program must not change it.
     */
    adoptFrom(source: ModuleScheduler<TNative>): void
    {
        this.source = source;
    }

    /** the record of `modulePath` when it went through every phase, without an error */
    private completed(modulePath: string): ModuleRecord<TNative> | undefined
    {
        const record = this.modules.get(modulePath);
        const phases = this.fullOptions?.allPhases ?? this.fullOptions?.phases;
        if (!record?.success || !record.output?.program || !phases || ModuleScheduler.isVirtual(modulePath))
            return undefined;
        for (const phase of phases)
            if (!(phase in record.executedPhases))
                return undefined;
        return record;
    }

    /**
     * Takes the compiled record of `modulePath` from the source scheduler, with what compiling it brought in: this table then
     * holds what it would hold had the module been compiled here.
     */
    private adopt(modulePath: string, options: CompilationOptions<TNative>): ModuleRecord<TNative> | undefined
    {
        const record = this.source?.completed(modulePath);
        if (!record)
            return undefined;
        this.modules.set(modulePath, record);
        for (const hook of ModuleScheduler.parsedHooks)
            hook(modulePath, record.output!.program, this.modules, options.target, options);
        const loaded = this.source!.loads.get(modulePath);
        if (loaded)
        {
            this.loads.set(modulePath, new Map(loaded));
            for (const [dependency, depth] of loaded)
                this.advance(dependency, depth, options);
        }
        return record;
    }

    private withPhases(options: CompilationOptions<TNative>): CompilationOptions<TNative>
    {
        if (options.phases)
        {
            this.fullOptions = options;
            return options;
        }
        return this.fullOptions ? { ...this.fullOptions, ...options, phases: this.fullOptions.phases } : options;
    }

    private static isVirtual(modulePath: string, _options?: CompilationOptions<any>): boolean
    {
        return ModuleScheduler.virtualModules.some(provider => provider.handles(modulePath));
    }

    /** registers the record of a module: a virtual one, or an empty one that `parse` fills */
    private load(modulePath: string, options: CompilationOptions<TNative>): ModuleRecord<TNative>
    {
        for (const provider of ModuleScheduler.virtualModules)
        {
            if (provider.handles(modulePath))
            {
                const virtual = provider.create(modulePath, options) as ModuleRecord<TNative>;
                this.modules.set(modulePath, virtual);
                return virtual;
            }
        }

        const record = new DefaultPipelineContext<PhaseName>(options.phases?.[0] ?? 'parse', {}) as unknown as ModuleRecord<TNative>;
        record.output = {
            program: { statementKind: 'program', statements: [] },
            imports: {},
            exports: {},
            lastPhase: options.phases?.[0],
        };
        this.modules.set(modulePath, record);
        this.parse(modulePath, record, options);
        return record;
    }

    /** the parse-only step: reads the file and parses it into the record, running no other phase */
    private parse(modulePath: string, record: ModuleRecord<TNative>, options: CompilationOptions<TNative>): void
    {
        const context = record as unknown as DefaultPipelineContext<PhaseName>;
        let text: string;
        try
        {
            text = readFileSync(modulePath, { encoding: 'utf-8' });
        }
        catch (e)
        {
            if ((e as { code?: unknown } | undefined)?.code === 'ENOENT')
            {
                context.reportRecoverableErrorWithCode(modulePath, 'No such module could be found named ' + modulePath);
                return;
            }
            throw e;
        }

        // a module parsed again (a fresh record) numbers from zero again
        this.counters.delete(modulePath);
        const parsed = this.inModule(modulePath, () => new PipelineRunner({
            ...options,
            isScript: false,
            scheduledParse: true,
            phases: ['parse'],
            allPhases: options.allPhases ?? options.phases,
            source: modulePath,
            compiledModules: this.modules,
        }).run<Program>(new StringCursor(text, modulePath), context as never));

        augmentResults(record, parsed);
        if (parsed.success && record.output)
        {
            record.output.lastPhase = 'parse';
            for (const hook of ModuleScheduler.parsedHooks)
                hook(modulePath, record.output.program, this.modules, options.target, options);
        }
    }
}
