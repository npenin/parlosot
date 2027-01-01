/**
 * Dynamic extension loader for loading compiler extensions from config or CLI.
 */

import type { CompilerExtension, ExtensionMetadata, OptionPlugin } from '../../shared/extensions.js';
import { PluginRegistry } from '../../pipeline/plugin-registry.js';
import type { PhaseName, PhasePlugin, PhaseSupport, PipelineContext, PipelinePhaseConfig } from '../../index.js';
import type { OperatorRegistry } from '../../shared/operator-registry.js';
import type { CompilationOptions } from '../../compiler/index.js';

export interface Extension<TType = string>
{
    metadata?: ExtensionMetadata;
    phases?: PipelinePhaseConfig<any>[];
    plugins: CompilerExtension<TType>[];
}

// ============================================================================
// Extension Loader Configuration
// ============================================================================

/**
 * Configuration for extension loading.
 */
export interface ExtensionConfig<TType = string>
{
    /** Paths to extension modules */
    extensions?: string[];
    /** Inline extension definitions */
    inlineExtensions?: Extension<TType>[];
    /** Search paths for extensions */
    searchPaths?: string[];
    /** Whether to load built-in extensions */
    loadBuiltins?: boolean;
    compiler?: Partial<CompilationOptions<TType>>;
}

/**
 * Result of loading an extension.
 */
export interface ExtensionLoadResult<TType = string>
{
    readonly success: boolean;
    readonly extension?: Extension<TType>;
    readonly error?: string;
    readonly path?: string;
}

// ============================================================================
// Extension Loader
// ============================================================================

/**
 * Loads compiler extensions dynamically from various sources.
 */
/** Registry of extensions: sync and static, so it can be compiled natively. Dynamic loading lives in `DynamicExtensionLoader` (extension-loader-node.ts). */
export class ExtensionLoader<TType>
{
    // (not `OptionPlugin<TType>[]`: an element typed by a generic interface of the class has no lowering yet)
    private readonly optionPlugins: { initializeOptions(options: unknown): void }[] = [];

    getPlugins<TPhase extends PhaseName, TContext extends PipelineContext<TPhase>, TAnyInput, TAnyOutput, TOutput extends TAnyOutput, TPrevious, TRoot extends PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TOutput, TPrevious, TRoot>>(phase: TPhase): PluginRegistry<TPhase, TContext, TAnyInput, TAnyOutput, TAnyOutput, TPrevious, TRoot>
    {
        const output = new PluginRegistry<TPhase, TContext, TAnyInput, TAnyOutput, TOutput, TPrevious, TRoot>(phase);

        // (arrays: a `Set` cast `as any` would not be adapted to the `Iterable` of the self-compiled compiler)
        output.registerPlugins(this.phasedRegistries[phase]?.pluginList() as any);
        output.registerPlugins(this.phasedRegistries['walk']?.pluginList() as any);

        return output;
    }

    initializeOptions(options: Omit<CompilationOptions<TType>, 'source'>)
    {
        Object.assign(this.options, options);

        for (let pluginIndex = 0; pluginIndex < this.optionPlugins.length; pluginIndex++)
            this.optionPlugins[pluginIndex]!.initializeOptions(options);
    }

    public readonly loadedExtensions = new Map<string, Extension<TType>>();

    public readonly options: Partial<CompilationOptions<TType>> = {};

    constructor(protected readonly baseDir: string = '')
    {
    }

    /**
     * Register an extension directly.
     */
    registerExtension(extension: Extension<TType>): void
    {
        const metadata = extension.metadata;
        if (!metadata)
            throw new Error('Extension has no metadata');
        if (this.loadedExtensions.has(metadata.name))
        {
            return;
        }
        this.loadedExtensions.set(metadata.name, extension);

        // If extension has a plugins method, get and register the plugins
        const plugins = extension.plugins ?? [];
        for (const plugin of plugins)
            this.registerPlugin(plugin);
    }

    public readonly phasedRegistries: { [key in PhaseName]?: PluginRegistry<key> } = {};

    /** Semantic analyzers */
    // public readonly emitPlugins: PluginRegistry<'emit', EmitPlugin<unknown, ExpressionLite | Statement, TType>> = new PluginRegistry();
    // public readonly semanticAnalyzers: PluginRegistry<SemanticAnalyzer<TType, ISemanticContext<TType>, any>> = new PluginRegistry();
    // public readonly astWalkers: AstPluginRegistry<WalkerPlugin<TType, unknown>, TType, ISemanticContext<TType>, void> = new AstPluginRegistry();

    // /** Code generators */
    // public readonly codeGenerators: PluginRegistry<CodeGenerator<TType, CodeGenContext, unknown>> = new PluginRegistry();


    /**
     * Register a single plugin based on its type.
     */
    public registerPlugin(plugin: CompilerExtension<TType>): void
    {
        const canPhases: string[] = [];
        const allNames: string[] = [];
        let obj: object = plugin;
        while (obj)
        {
            const ownNames = Object.getOwnPropertyNames(obj);
            for (let nameIndex = 0; nameIndex < ownNames.length; nameIndex++)
            {
                allNames.push(ownNames[nameIndex]!);
                if (ownNames[nameIndex]!.startsWith('can_'))
                    canPhases.push(ownNames[nameIndex]!);
            }
            obj = Object.getPrototypeOf(obj);
        }
        // const canPhases = Object.getOwnPropertyNames(plugin).filter(x => x.startsWith('can_')).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(plugin)).filter(x => x.startsWith('can_')));

        if ('initializeOptions' in plugin)
            this.optionPlugins.push(plugin);

        for (const canPhase of canPhases)
        {
            const phase = canPhase.substring(4) as PhaseName;
            // (`can_<phase>` is a method: its name is in `canPhases`; reading it back as `any` and asking `typeof` is not available to the native dialect)
            const isPhasePluginFor = (candidate: string): boolean => allNames.indexOf(`can_${candidate}`) >= 0 && allNames.indexOf(candidate) >= 0;
            if (isPhasePluginFor(phase) || isPhasePluginFor('walk'))
            {
                this.phasedRegistries[phase] = this.phasedRegistries[phase] as any ?? new PluginRegistry<PhaseName>(phase);
                this.phasedRegistries[phase]!.registerPlugin(plugin as any);
            }
        }

    }

    public static isPhasePlugin<TPhase extends PhaseName>(phase: TPhase, ext: any): ext is PhasePlugin<TPhase>
    {
        return ext && typeof ext == 'object' && typeof ext[`can_${phase}`] === 'function'
            && typeof ext[phase] === 'function';
    }

    // public static isParserPlugin<TType>(ext: any): ext is ParserPlugin<Expression | Statement, TType>
    // {
    //     return typeof ext.can_parse === 'function'
    //         && typeof ext.parse === 'function';
    // }

    // public static isEmitPlugin<TType>(ext: any): ext is EmitPlugin<unknown, Expression | Statement>
    // {
    //     return typeof ext?.can_emit === 'function'
    //         && typeof ext?.emit === 'function';
    // }

    // public static isAstWalker<TType>(ext: any): ext is NoPhaseSupport<TType>
    // {
    //     return typeof ext?.can_walk === 'function'
    //         && typeof ext?.walk === 'function';
    // }

    // public static isCodeGenerator<TType, TOutput>(ext: any): ext is CodeGenerator<TType, CodeGenContext, TOutput>
    // {
    //     return typeof ext?.createContext === 'function'
    //         && Array.isArray(ext?.supportedTargets);
    // }

    /**
     * Get all loaded extensions.
     */
    /** the declaration of a phase by the loaded extensions (the first one that declares requirements wins) */
    phaseConfig(name: PhaseName): PipelinePhaseConfig<any> | undefined
    {
        let found: PipelinePhaseConfig<any> | undefined;
        for (const extension of this.loadedExtensions.values())
            for (const phase of extension.phases ?? [])
                if (phase.name === name)
                {
                    found ??= phase;
                    if (phase.imports)
                        return phase;
                }
        return found;
    }

    getExtensions(): Extension<TType>[]
    {
        return Array.from(this.loadedExtensions.values());
    }

    // /**
    //  * Get extensions by type.
    //  */
    // getParserPlugins(): ParserPlugin<Expression | Statement, TType>[]
    // {
    //     return this.getExtensions().flatMap(ext => ext.plugins).filter(ExtensionLoader.isParserPlugin<TType>);
    // }

    // getSemanticAnalyzers(): SemanticAnalyzer<TType>[]
    // {
    //     return this.getExtensions().flatMap(ext => ext.plugins).filter(ExtensionLoader.isSemanticAnalyzer<TType>);
    // }

    // getCodeGenerators(): CodeGenerator<TType, CodeGenContext, unknown>[]
    // {
    //     return this.getExtensions().flatMap(ext => ext.plugins).filter(ExtensionLoader.isCodeGenerator<TType, unknown>);
    // }

    protected isExtension(value: any): value is Extension<TType>
    {
        return value && Array.isArray(value.plugins) || typeof value == 'function';
    }
}