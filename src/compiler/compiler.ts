/**
 * Core Compiler - Generator-Agnostic
 * 
 * Extended compiler that builds on the existing Parser and plugin system.
 * This integrates statements, semantic analysis, and multi-target code generation
 * while remaining completely independent of specific code generators (LLVM, WebAssembly, etc.).
 * 
 * Code generators are pluggable extensions that implement the CodeGenerator interface.
 * See docs/generator-architecture.md for the plugin architecture details.
 */

import { StringCursor } from '../parser/parser.js';
import { ModuleScheduler } from './module-scheduler.js';
import type {
    CompilationOptions,
} from './types.js';
import { CompilationTarget } from './types.js';
import type { PhaseName, PipelineRunResult } from '../pipeline/types.js';
import { DefaultPipelineContext } from '../pipeline/context.js';
import { PipelineRunner } from '../pipeline/runner.js';
import { OperatorRegistry } from '../shared/operator-registry.js';
import { ExtensionLoader } from '../core/extension-loader/extension-loader.js';

// ============================================================================
// Compiler Class
// ============================================================================

/**
 * Main compiler that extends the existing Parser with statements,
 * semantic analysis, and multi-target code generation.
 */
export class Compiler<Kind, TOutput>
{
    /** The underlying expression parser */
    // public readonly parser: Parser<TType>;

    /** Compilation options */
    public readonly options: CompilationOptions<Kind>;

    // public readonly loader: ExtensionLoader<TType>;

    /** Registry of compiled modules for multi-file compilation */
    // public readonly compiledModules: Map<string, PipelineRunResult<{ program: Program; exports: Record<string, TType>, ir: TOutput }>> = new Map();

    public runner: PipelineRunner;

    constructor(options: Partial<CompilationOptions<Kind>> = {})
    {
        // this.parser = parser ?? loader?.parser ?? new Parser<TType>(options);
        // this.loader = loader ?? new ExtensionLoader(options?.);
        // this.parser.compiler = this;
        this.options = {
            target: options.target ?? CompilationTarget.LLVM_IR,
            runtime: options.runtime ?? 'libc',
            optimize: options.optimize ?? false,
            ...(options.pointerBytes ? { pointerBytes: options.pointerBytes } : {}),
            ...(options.cTarget ? { cTarget: options.cTarget } : {}),
            ...(options.object ? { object: true } : {}),
            debug: options.debug ?? false,
            outputPath: options.outputPath,
            loader: options.loader ?? new ExtensionLoader<Kind>(),
            operators: options.operators ?? new OperatorRegistry('='),
            // extensions: options.extensions ?? [],
            isScript: options.isScript ?? true,
            entryPoint: options.entryPoint ?? 'main',
            phases: options.phases ?? [],
            source: options.source ?? 'internalmemory',
            compiledModules: options?.compiledModules ?? new Map(),
        };

        if (!options.loader)
            this.options.loader.initializeOptions(this.options);



        if (!this.options.phases.length)
        {
            const extensionPhases = Array.from(this.options.loader?.loadedExtensions.values() ?? []).map(e => e.phases);
            if (!extensionPhases.length)
                this.options.phases = ['parse', 'resolveImport', 'inferType', 'emit'];
            else
            {
                // (plain loops below: the self-compiled compiler has no `new Set([..])`, and an array and a `Set` share no iteration)
                const phaseSet = new Set<PhaseName>();
                const adjacency = new Map<PhaseName, Set<PhaseName>>();
                const indegree = new Map<PhaseName, number>();
                const explicitBoundaryUsage = new Set<PhaseName>();

                const registerPhase = (phase?: PhaseName) =>
                {
                    if (!phase)
                        return;

                    if (!adjacency.has(phase))
                    {
                        phaseSet.add(phase);
                        adjacency.set(phase, new Set());
                        indegree.set(phase, 0);
                    }
                };

                registerPhase('parse');
                registerPhase('emit');

                /** the phases that had to wait for `phase` no longer do */
                const release = (phase: PhaseName) =>
                {
                    const next = adjacency.get(phase);
                    if (next)
                        for (const nextPhase of next)
                            indegree.set(nextPhase, (indegree.get(nextPhase) ?? 0) - 1);
                };

                for (const phases of extensionPhases)
                {
                    // (`!phases`: natively `Array.isArray` answers from the declared type, which says nothing of a missing value)
                    if (!phases || !Array.isArray(phases))
                        continue;

                    const normalizedPhases: PhaseName[] = [];
                    for (const declared of phases)
                    {
                        const phase: any = declared;
                        if (phase.name === undefined || phase.enabled)
                        {
                            // (`string` locals: a value out of `any` becomes the text itself, which the sets below compare)
                            let name: string = phase;
                            if (phase.name !== undefined)
                                name = phase.name;
                            if (name)
                                normalizedPhases.push(name as PhaseName);
                        }
                    }

                    for (const phase of normalizedPhases)
                    {
                        registerPhase(phase);
                    }

                    for (let i = 0; i < normalizedPhases.length - 1; i++)
                    {
                        const before = normalizedPhases[i];
                        const after = normalizedPhases[i + 1];

                        registerPhase(before);
                        registerPhase(after);

                        if (before && after && !adjacency.get(before)?.has(after))
                        {
                            adjacency.get(before)!.add(after);
                            indegree.set(after, (indegree.get(after) ?? 0) + 1);
                        }
                    }
                }

                const result: PhaseName[] = [];
                const taken = new Set<PhaseName>();

                // `parse` first and `emit` last whenever the order of the others allows it
                while (taken.size < phaseSet.size)
                {
                    // ('' for none)
                    let chosen: string = '';
                    for (const phase of phaseSet)
                    {
                        if (taken.has(phase) || (indegree.get(phase) ?? 0) !== 0)
                            continue;
                        if (phase === 'parse')
                        {
                            chosen = phase;
                            break;
                        }
                        if (chosen === '' || chosen === 'emit')
                            chosen = phase;
                    }
                    if (chosen === '')
                        break;

                    result.push(chosen as PhaseName);
                    taken.add(chosen as PhaseName);
                    release(chosen as PhaseName);
                }

                if (!taken.has('parse'))
                    result.unshift('parse');
                if (!taken.has('emit'))
                    result.push('emit');

                this.options.phases = result;
            }
        }

        ModuleScheduler.of(this.options);
        this.runner = new PipelineRunner(this.options);
    }

    // ========================================================================
    // Code Emission (uses existing plugin system)
    // ========================================================================

    // /**
    // * Emit code for an expression using the emit registry.
    //  */
    // emitExpression(expression: ExpressionLite, context: CodeGenContext): CompilerResult
    // {
    //     return this.loader.emitPlugins.handle(expression, context);
    // }

    // /**
    //  * Emit code for a statement.
    //  */
    // emitStatement(statement: Statement, context: CodeGenContext): CompilerResult
    // {
    //     const result = this.loader.emitPlugins.handleWithMatch(statement, context);
    //     if (result.matched)
    //         return result.value!;

    //     // Handle expression statements directly
    //     if (statement.statementKind === 'expression')
    //     {
    //         const exprStmt = statement as ExpressionStatement;
    //         return this.emitExpression(exprStmt.expression, context);
    //     }

    //     throw new Error(`No statement plugin can emit: ${statement.statementKind}`);
    // }

    // ========================================================================
    // Semantic Analysis
    // ========================================================================

    // /**
    //  * Run semantic analysis on a program.
    //  */
    // analyze(program: Program, contextOverride?: ISemanticContext<TType>, baseDir?: string): { result: AnalysisResult, context: ISemanticContext<TType> }
    // {
    //     const errors: AnalysisError[] = [];
    //     const warnings: AnalysisWarning[] = [];
    //     const aggregate: AnalysisResult = { success: true, errors, warnings };

    //     const context = contextOverride ?? new SemanticContext<TType>('semantic');

    //     // Set up context for import resolution
    //     if (!('baseDir' in context) && baseDir)
    //     {
    //         (context as any).baseDir = baseDir;
    //     }
    //     if (!('compiledModules' in context))
    //     {
    //         (context as any).compiledModules = this.compiledModules;
    //     }

    //     // Run analyzers in priority order
    //     const sortedAnalyzers = [...this.loader.semanticAnalyzers.plugins]
    //         .sort((a, b) => b.priority - a.priority);

    //     for (const analyzer of sortedAnalyzers)
    //     {
    //         analyzer.initialize?.(this.loader);

    //         if (analyzer.canHandle(program, context, analyzer))
    //         {
    //             augmentResults(aggregate, analyzer.handle(program, context, analyzer));
    //         }

    //         if (analyzer.finalize)
    //         {
    //             augmentResults(aggregate, analyzer.finalize(context));
    //         }
    //     }

    //     return {
    //         result: aggregate,
    //         context
    //     };
    // }


    // ========================================================================
    // Compile Pipeline
    // ========================================================================

    /**
     * Full compilation pipeline: parse -> analyze -> generate.
     */
    compile(source: string, sourceFileName: string = this.options.source, isModule: boolean = false): PipelineRunResult<TOutput>
    {
        if (!isModule)
        {
            this.options.compiledModules!.clear();
        }

        // const parseContext: ParseContext = Object.assign(new DefaultPipelineContext('parse'), {
        //     currentMode: 'program',
        //     sourceFileName: sourceFileName,
        //     compiledModules: this.options.compiledModules
        // });

        const context = new DefaultPipelineContext(this.options.phases[0] ?? 'parse', {});
        this.options.compiledModules!.set(sourceFileName, context);

        return this.runner.run(new StringCursor(source, sourceFileName), context as any)

        // try
        // {
        //     const program = this.parser.parseProgram(cursor, parseContext);

        //     const generator = this.loader.codeGenerators.plugins.find(
        //         g => g.supportedTargets.includes(this.options.target)
        //     ) as CodeGenerator<TType, CodeGenContext, TOutput> | undefined;

        //     if (!generator)
        //     {
        //         throw new Error(`No code generator found for target: ${this.options.target}`);
        //     }

        //     const semanticContext = new SemanticContext<TType>('semantic');
        //     const codeGenContext = generator.createContext(this, semanticContext);
        //     semanticContext.codeGen = codeGenContext
        //     if (isModule)
        //     {
        //         (codeGenContext.options as CompilationOptions).isScript = false;
        //     }

        //     // Set base directory from input parameter or from outputPath
        //     const resolvedBaseDir = baseDir ?? (this.options.outputPath ? path.dirname(this.options.outputPath) : process.cwd());

        //     // Analyze (with base directory for import resolution)
        //     const analysisResult = this.analyze(program, semanticContext, resolvedBaseDir);
        //     if (!analysisResult.result.success)
        //         return analysisResult.result;

        //     // Re-discover imports after semantic analyzers that may mutate the AST
        //     const importResolver = new ImportResolverAnalyzer();
        //     importResolver.handle(program, analysisResult.context as any);

        //     // Process discovered imports (synchronously)
        //     const discoveredImports = (analysisResult.context as any).discoveredImports;
        //     if (discoveredImports && discoveredImports.length > 0)
        //     {
        //         const importErrors = this.processDiscoveredImports(discoveredImports, resolvedBaseDir);
        //         if (importErrors.length > 0)
        //         {
        //             analysisResult.result.errors.push(...importErrors);
        //             analysisResult.result.success = false;
        //         }
        //     }

        //     if (!analysisResult.result.success)
        //         return analysisResult.result;

        //     this.registerImportedClassFields(codeGenContext);

        //     // Generate
        //     return this.generate(program, generator, codeGenContext);
        // }
        // catch (error)
        // {
        //     if (error && typeof error == 'object' && 'message' in error && typeof error.message === 'string')
        //     {
        //         return {
        //             success: false,
        //             errors: [{
        //                 message: error.message,
        //                 code: 'code' in error ? error.code as string : undefined,
        //                 line: 'line' in error && typeof error.line === 'number' ? error.line : cursor.getLineNo(),
        //                 column: 'column' in error && typeof error.column === 'number' ? error.column : cursor.getColumn(),
        //                 name: 'name' in error && typeof error.name === 'string' ? error.name : undefined,
        //                 stack: 'stack' in error && typeof error.stack === 'string' ? error.stack : undefined
        //             }],
        //             warnings: []
        //         };
        //     }
        //     throw new Error(`Compilation failed`, { cause: error });
        // }
    }

    // /**
    //  * Process discovered imports and compile imported modules
    //  */
    // private processDiscoveredImports(imports: any[], baseDir: string): AnalysisError[]
    // {
    //     const errors: AnalysisError[] = [];

    //     for (const importInfo of imports)
    //     {
    //         try
    //         {
    //             const resolvedPath = importInfo.resolvedPath ?? path.resolve(baseDir, importInfo.importPath);

    //             if (isStandardLibrary(importInfo.importPath))
    //             {
    //                 continue;
    //             }

    //             if (!fs.existsSync(resolvedPath))
    //             {
    //                 errors.push({
    //                     message: `Imported module not found: ${importInfo.importPath}`,
    //                     code: 'IMPORT_NOT_FOUND'
    //                 });
    //                 continue;
    //             }

    //             // Skip if already compiled
    //             if (this.compiledModules.has(resolvedPath))
    //             {
    //                 continue;
    //             }

    //             // Read the file synchronously
    //             const sourceSync = fs.readFileSync(resolvedPath, 'utf-8');

    //             const parseContext: ParseContext = Object.assign(new DefaultPipelineContext('parse'), {
    //                 currentMode: 'statements',
    //                 sourceFileName: resolvedPath
    //             });
    //             // Parse and cache module AST so imported class metadata is available
    //             const importProgram = this.parser.parseProgram(new StringCursor(sourceSync), parseContext);

    //             this.compiledModules.set(resolvedPath, {
    //                 program: importProgram,
    //                 ir: undefined as any
    //             });

    //             // Compile the imported module
    //             const importResult = this.compile(sourceSync, importInfo.importPath, path.dirname(resolvedPath), true);
    //             if (!importResult.success)
    //             {
    //                 errors.push(...importResult.diagnostics.map(err => ({
    //                     message: `Error in imported module ${importInfo.importPath}: ${err.message}`,
    //                     code: 'IMPORT_COMPILATION_ERROR',
    //                     line: err.span?.line,
    //                     column: err.span?.column,
    //                     name: err.code,
    //                     stack: err.stack
    //                 })));
    //                 continue;
    //             }

    //             // Store emitted IR when available, while preserving parsed program metadata
    //             if (importResult.output)
    //             {
    //                 this.compiledModules.set(resolvedPath, {
    //                     program: importProgram,
    //                     ir: importResult.output
    //                 });
    //             }
    //         } catch (error)
    //         {
    //             errors.push({
    //                 message: `Error loading import ${importInfo.importPath}: ${error instanceof Error ? error.message : String(error)}`,
    //                 code: 'IMPORT_LOAD_ERROR'
    //             });
    //         }
    //     }

    //     return errors;
    // }

    // private registerImportedClassFields(
    //     context: CodeGenContext,
    // ): void
    // {
    //     if (!('registerClassFields' in context) || typeof context.registerClassFields !== 'function')
    //     {
    //         return;
    //     }

    //     for (const module of this.compiledModules.values())
    //     {
    //         for (const statement of module.program.statements)
    //         {
    //             if (statement.statementKind !== 'class-declaration')
    //             {
    //                 continue;
    //             }

    //             const classDecl = statement as ClassDeclaration<any>;
    //             const fields = classDecl.properties.map(prop => ({
    //                 name: prop.name,
    //                 type: (prop.type as any)?.internalType ?? 'i32'
    //             }));

    //             context.registerClassFields(classDecl.name, fields);
    //         }
    //     }
    // }

    // /**
    //  * Simple expression compilation (for backwards compatibility).
    //  * Uses the existing Parser directly.
    //  */
    // compileExpression(source: string): { ast: Expression | undefined; emit: (context: CodeGenContext) => CompilerResult | undefined }
    // {
    //     const cursor = new StringCursor(source);
    //     const ast = this.parser.parse(cursor) as Expression | undefined;

    //     return {
    //         ast,
    //         emit: (context: CodeGenContext) => ast ? this.emitExpression(ast, context) : undefined
    //     };
    // }
}

// Re-export CompilationTarget for convenience
export { CompilationTarget } from './types.js';
