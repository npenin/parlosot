import { DefaultPipelineContext } from './context.js';
import
{
    type PhaseName,
    type PipelineContext,
    type PipelinePhaseConfig,
    type PipelineRunResult,
    type PipelineRunnerOptions,
    type PipelineDiagnostic
} from './types.js';
import { ExtensionLoader } from '../core/extension-loader/extension-loader.js';
import type { CompilationOptions } from '../compiler/index.js';
import type { StringCursor } from '../parser/parser.js';
import { getModuleDependencies, type ModuleDependencies } from './module-registry.js';

const PARSE_PHASE: PhaseName = 'parse';

export function augmentResults<T>(origin: PipelineRunResult<T>, augmented?: PipelineRunResult): PipelineRunResult<T>
{
    if (!augmented || augmented === origin)
        return origin;
    origin.success = origin.success && augmented.success;
    origin.canContinue = origin.canContinue && augmented.canContinue;
    if (origin.diagnostics !== augmented.diagnostics)
    {
        const dedupe = new Set<PipelineDiagnostic>(origin.diagnostics);
        origin.diagnostics = Array.from(dedupe.union(new Set(augmented.diagnostics)));
    }
    return origin;
}

function toPhaseConfig(phase: PhaseName | PipelinePhaseConfig): PipelinePhaseConfig
{
    return typeof phase === 'string'
        ? { name: phase, enabled: true }
        : { ...phase, enabled: phase.enabled ?? true };
}

export class PipelineRunner<TContextMap extends { [key in PhaseName]: PipelineContext<key> } = { [key in PhaseName]: PipelineContext<key> }>
{
    // private readonly plugins: { [key in PhaseName]?: PluginRegistry<key,
    //     TContextMap[key] & PipelineContext<key>, unknown, PipelineRunResult<key>
    // > } = {}
    phases: PipelinePhaseConfig<PhaseName>[];
    loader: ExtensionLoader<any>;

    constructor(private readonly options: PipelineRunnerOptions<PhaseName, PipelineContext<PhaseName>>)
    {
        if (!options.phases)
            throw new Error('PipelineRunner requires a list of phases to run');

        if (options.debug)
            DefaultPipelineContext.enableStackCapture();

        this.phases = options.phases.map(toPhaseConfig);

        this.loader = options.loader ?? new ExtensionLoader(undefined);

        if (options.plugins)
            for (const plugin of options.plugins)
                this.loader.registerPlugin(plugin as any);
    }

    /**
     * Runs the configured phases.
     *
     * By default `parse` is always run first on `source`. When `resume` is
     * given, `source` is instead the artifact produced by an earlier run
     * (typically the parsed program) and only the configured non-parse phases
     * run on it; `context.executedPhases` must already hold the contexts of the
     * phases that ran before.
     */
    run<TOutput = unknown>(
        source: string | StringCursor | unknown,
        context: PipelineContext<PhaseName> | null = null,
        resume: boolean = false,
    ): PipelineRunResult<TOutput>
    {
        const configuredPhases = this.phases.map(toPhaseConfig).filter(phase => phase.enabled !== false);
        const nonParsePhases = configuredPhases.filter(phase => phase.name !== PARSE_PHASE);
        const phasePlan: PipelinePhaseConfig[] = resume
            ? nonParsePhases
            : [{ name: PARSE_PHASE, enabled: true }, ...nonParsePhases];

        context ??= new DefaultPipelineContext(phasePlan[0]?.name ?? PARSE_PHASE);

        // the module being run is mid-pipeline until this returns (a cycle back to it must not start it again)
        const dependencies = getModuleDependencies(this.options.compiledModules);
        const modulePath = this.options.source;
        const entered = !!dependencies && !!modulePath && dependencies.enter(modulePath);
        try
        {
            return this.runPhases<TOutput>(source, context, phasePlan, dependencies, modulePath);
        }
        finally
        {
            if (entered)
                dependencies!.exit(modulePath!);
        }
    }

    private runPhases<TOutput>(
        source: unknown,
        context: PipelineContext<PhaseName>,
        phasePlan: PipelinePhaseConfig[],
        dependencies: ModuleDependencies | undefined,
        modulePath: string | undefined,
    ): PipelineRunResult<TOutput>
    {
        let currentArtifact: any = source;

        for (const phase of phasePlan)
        {
            const phaseName = phase.name as PhaseName;
            console.log('starting phase ' + phaseName + ' on ' + this.options.source + ' @' + Date.now())
            context.currentPhase = phaseName as any;

            // the phase declares what the modules this one imports must have reached before it runs
            const requirement = phase.imports ?? this.loader.phaseConfig(phaseName)?.imports;
            if (requirement && dependencies && modulePath)
            {
                const unsatisfied = dependencies.satisfyImports(modulePath, requirement, this.options);
                if (unsatisfied)
                    augmentResults(context, unsatisfied);
                if (!context.success)
                    return context;
            }

            const phasePlugins = this.loader.getPlugins(phaseName);

            if (!phasePlugins || phasePlugins.plugins.size == 0)
                return context.reportUnrecoverableError(`No plugins registered for phase '${phaseName}'`);

            const rootPlugins = phasePlugins.roots;

            if (rootPlugins.size > 1)
                return context.reportUnrecoverableError(`Multiple root plugins registered for phase '${phaseName}': ${Array.from(rootPlugins).map(p => p.constructor.name).join(', ')}`);

            phase.root = Array.from(rootPlugins)[0] as any;

            if (!phase.root)
                return context.reportUnrecoverableError(`No root plugin registered for phase '${phaseName}'`);

            let phaseContext: PipelineContext<any> | undefined;
            const contextFactory = phase.root as unknown as { createContext?: (previous: PipelineContext<any>, loader: ExtensionLoader<any>, options: CompilationOptions<any>) => PipelineContext<any> };
            if (contextFactory.createContext)
                phaseContext = contextFactory.createContext!(context, this.loader, this.options);
            else
                phaseContext = new DefaultPipelineContext(phaseName, context.executedPhases);

            if ('initialize' in phase.root && typeof phase.root.initialize == 'function')
                phase.root.initialize(this.loader);

            const result = (phase.root as any)[phaseName](currentArtifact, phaseContext, phase.root) as PipelineRunResult<any>;

            augmentResults(context, result);

            if (!phaseContext.success)
                return context;

            if ('finalize' in phase.root && typeof phase.root.finalize == 'function')
                phase.root.finalize(context);

            // (copied key by key: the self-compiled compiler gets a computed key in a spread literal wrong)
            const executed: { [key: string]: unknown } = {};
            const before = context.executedPhases as unknown as { [key: string]: unknown };
            for (const key of Object.keys(before))
                executed[key] = before[key];
            executed[phaseName] = phaseContext;
            context.executedPhases = executed as typeof context.executedPhases;
            currentArtifact = result.output ?? currentArtifact;
        }

        return context.pass(currentArtifact);
    }
}
