/**
 * The command line compiler, shared by its two entry points: `cli.ts` (Node, loads extensions at run time) and
 * `cli-native.ts` (the native `psot`, its extensions linked in). The entry gives the loader (`CliExtensionLoader`).
 */

// Extension system (each from its own module: `extensions/index.js` also links in the JavaScript backend, which the
// native `psot` does not have)
import { BaseExtension } from '../extensions/base.js';
import { MathExtension } from '../extensions/math.js';
import { LogicExtension } from '../extensions/logic.js';
import { CoreStatementsExtension } from '../extensions/core-statements.js';
import { TypeScriptExtension } from '../extensions/typescript.js';
import { createLLVMExtension } from '../extensions/llvm.js';
import type { ExtensionPreset } from '../extensions/presets.js';

// Compiler system
import
{
    Compiler,
    CompilationTarget,
    type Extension,
    ImportResolverAnalyzer,
    type NativeRuntime,
} from '../compiler/index.js';
import { targetTripleDefinition } from '../compiler/llvm/process-entry.js';
import { boxesRuntimeModule, boxSignatures, functionsTakingSlots } from '../compiler/llvm/box-storage.js';
import { CompileSession } from '../compiler/compile-session.js';
import { DiskModuleCache } from '../shared/module-cache.js';
import { ModuleScheduler } from '../compiler/module-scheduler.js';
import type { CompilationOptions } from '../compiler/types.js';
import { isRuntimeSource } from '../shared/source-root.js';
import { ExtensionLoader, type ExtensionLoadResult } from '../shared/extension-loader.js';


import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { collectorFiles, useCollectorAllocator } from '../shared/gc.js';
import { compileCached } from '../shared/object-cache.js';
import { findJSValueMixes } from '../compiler/llvm/jsvalue-check.js';
import { buildImportGraph, renderImportTree } from '../shared/import-cycle-tool.js';
import { llvmSerialize } from '../shared/llvm-serialize.js';
import { formatAnalysisError } from '../pipeline/index.js';
import { Parser } from '../parser/parser.js';
import type { LLVMIRModule, LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';
import type { PipelineRunResult } from '../pipeline/types.js';
import { libraryLinkFlags } from '../ffi/library-modules.js';
import type { JavaScriptOutput } from '../compiler/javascript/source-map.js';
import type { CompiledModuleInfo } from '../compiler/semantic/plugins/resolve-import/root.js';
// import { llvmSerialize, type LLVMIRModule, type LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';
// import type { LLVMOutput } from '../compiler/llvm/index.js';


/** what the driver needs from the loader of an entry point: where `-c` and `-e` extensions come from is its business */
export interface CliExtensionLoader extends ExtensionLoader<any>
{
    loadFromConfig(configPath: string): Promise<ExtensionLoadResult<any>[]>;
    loadFromCLI(extensionPaths: string[]): Promise<ExtensionLoadResult<any>[]>;
    loadExtension(extensionPath: string): Promise<ExtensionLoadResult<any>>;
}

// ============================================================================
// CLI Argument Parsing
// ============================================================================

interface CLIOptions
{
    source?: string;
    output?: string;
    target: CompilationTarget;
    /** what the output runs on (`--arch`); without it the LLVM backend writes IR (`-r` builds for this machine) */
    arch?: TargetArch;
    runtime?: NativeRuntime;
    optimize?: boolean;
    /** native output: use the garbage collector (the default with the libc runtime) */
    gc?: boolean;
    /** reuse the object files of the runtime modules from earlier builds (the default) */
    cache?: boolean;
    /** list where a JSValue and a `ptr` meet without a conversion */
    checkValues?: boolean;
    debug?: boolean;
    /** write one relocatable object (no `main`, no executable) that C links against */
    object?: boolean;
    /** with `object`: refuse code that needs the JS runtime (strings, arrays, objects, closures, the collector) */
    freestanding?: boolean;
    extensions: string[];
    run?: boolean;
    configPath?: string;
    preset: ExtensionPreset;
    importTree?: boolean;
    loader?: ExtensionLoader<any>
    /** `--batch <file>`: compile every program the file lists, in this process (`runBatch`) */
    batch?: string | undefined;
    /** `--log <file>`: in a batch, where a program's messages go */
    log?: string | undefined;
    /** set when the arguments already end the program (`--help`, a bad value): the code to end with */
    exitCode?: number | undefined;
}

/** `any` runs anywhere: WebAssembly for the LLVM backend, JavaScript as it is */
type TargetArch = 'any' | 'x64' | 'arm64' | 'wasm32';

const architectures: TargetArch[] = ['any', 'x64', 'arm64', 'wasm32'];

/** the clang / llc target of `--arch wasm32`: what Emscripten links (32 bit pointers) */
const wasm32Triple = 'wasm32-unknown-emscripten';

function parseArgs(args: string[]): CLIOptions
{
    const options: CLIOptions = {
        target: CompilationTarget.LLVM_IR,
        extensions: [],
        preset: 'none',
    };

    for (let i = 0; i < args.length; i++)
    {
        const arg = args[i]!;

        if (arg === '-o' || arg === '--output')
        {
            const nextArg = args[++i];
            if (nextArg !== undefined)
            {
                options.output = nextArg;
            }
        } else if (arg === '-t' || arg === '--target')
        {
            const target = args[++i] as CompilationTarget;
            if (Object.values(CompilationTarget).includes(target))
            {
                options.target = target;
            } else
            {
                console.error(`Unknown target: ${target}`);
                console.error(`Available: ${Object.values(CompilationTarget).join(', ')}`);
                options.exitCode = 1;
                return options;
            }
        } else if (arg === '--arch')
        {
            const arch = args[++i] as TargetArch;
            if (architectures.includes(arch))
                options.arch = arch;
            else
            {
                console.error(`Unknown architecture: ${arch}`);
                console.error(`Available: ${architectures.join(', ')}`);
                options.exitCode = 1;
                return options;
            }
        } else if (arg === '--runtime')
        {
            const runtime = args[++i];
            if (runtime === 'libc' || runtime === 'musl')
                options.runtime = runtime;
            else
            {
                console.error(`Unknown runtime: ${runtime}`);
                console.error('Available: libc, musl');
                options.exitCode = 1;
                return options;
            }
        } else if (arg === '--no-gc')
        {
            options.gc = false;
        } else if (arg === '--check-values')
        {
            options.checkValues = true;
        } else if (arg === '--no-cache')
        {
            options.cache = false;
        } else if (arg === '-O' || arg === '--optimize')
        {
            options.optimize = true;
        } else if (arg === '--object')
        {
            options.object = true;
        } else if (arg === '--freestanding')
        {
            options.freestanding = true;
            options.object = true;
        } else if (arg === '-g' || arg === '--debug')
        {
            options.debug = true;
        } else if (arg === '-e' || arg === '--extension')
        {
            options.extensions.push(args[++i]!);
        } else if (arg === '-c' || arg === '--config')
        {
            const configArg = args[++i];
            if (configArg !== undefined)
            {
                options.configPath = configArg;
            }
        } else if (arg === '-p' || arg === '--preset')
        {
            const preset = args[++i] as ExtensionPreset;
            if (['none', 'minimal', 'basic', 'full'].includes(preset))
            {
                options.preset = preset;
            } else
            {
                console.error(`Unknown preset: ${preset}`);
                console.error(`Available: none, minimal, basic, full`);
                options.exitCode = 1;
                return options;
            }
        } else if (arg === '-r' || arg === '--run')
        {
            options.run = true;
        } else if (arg === '--batch')
        {
            options.batch = args[++i];
        } else if (arg === '--log')
        {
            options.log = args[++i];
        } else if (arg === '--import-tree' || arg === '--cycle-tree')
        {
            options.importTree = true;
        } else if (arg === '-h' || arg === '--help')
        {
            printHelp();
            options.exitCode = 0;
            return options;
        } else if (!arg.startsWith('-'))
        {
            options.source = arg;
        }
    }

    const unsupported = unsupportedArch(options);
    if (unsupported)
    {
        console.error(unsupported);
        options.exitCode = 1;
    }

    return options;
}

function unsupportedArch(options: CLIOptions): string | undefined
{
    if (options.target === CompilationTarget.JavaScript && options.arch && options.arch !== 'any')
        return `${options.target} only supports --arch any`;
    if (options.target === CompilationTarget.LLVM_IR && options.arch === 'any' && options.run)
        return '-r cannot run WebAssembly (--arch any): build it and load it from a host';
    if (options.arch === 'wasm32' && !options.object)
        return '--arch wasm32 builds objects only for now: add --object (wasm-ld or Emscripten links them)';
    if (options.arch === 'wasm32' && options.run)
        return '-r cannot run WebAssembly (--arch wasm32)';
    return undefined;
}

function printHelp(): void
{
    console.log(`
Parlosot - Many languages. One language of execution.

Usage: psot [options] <input>

Options:
  -o, --output <file>     Output file path
  -t, --target <target>   Backend extension (compiler/llvm, compiler/javascript)
      --arch <arch>       What the output runs on (any, x64, arm64; wasm32 with --object)
      --runtime <runtime> Native runtime for executable targets (libc, musl)
  -O, --optimize          Optimize native output (whole program, link time)
      --no-gc             Native output without the garbage collector (nothing is ever freed)
      --no-cache          Recompile the runtime modules instead of reusing their code and object
                          files (build/module-cache, build/object-cache)
      --check-values      List where a JSValue and a ptr meet without a conversion
  -g, --debug             Include debug information
  -p, --preset <preset>   Extension preset (none, minimal, basic, full)
  -e, --extension <path>  Load additional extension from path
  -c, --config <file>     Load configuration file
  -r, --run               Run the compiled executable
      --import-tree       Show the import dependency tree and detect cycles
      --batch <file>      Compile every program the file lists, one per line as a JSON array of
                          arguments (source, -o, --arch, --log <file>, ...). The runtime is compiled
                          once for all of them. Prints one "psot-batch {...}" line per program
      --log <file>        In a batch: write this program's messages to <file>
  -h, --help              Show this help message

Targets:
  compiler/llvm        - LLVM backend (default)
  compiler/javascript  - JavaScript modules and .d.ts declarations

Architectures:
  (none)   - compiler/llvm writes LLVM IR; -r builds and runs for this machine
  any      - compiler/llvm: WebAssembly (wasm64; the C functions it uses are imports from "env")
             compiler/javascript: the only value
  x64      - compiler/llvm: native x86_64 executable
  arm64    - compiler/llvm: native ARM64 executable

Extension Presets:
  none     - No extensions (default): only what a config file or -e loads, else the parser
             recognizes nothing. Without -c, ./compiler.config.json is loaded if it exists
  minimal  - Base only (numbers, strings, identifiers, parenthesis)
  basic    - Base + math + core statements
  full     - All extensions

Examples:
  compiler input.src -o output
  compiler input.src --arch arm64 -o program
  compiler input.src --arch any -o program.wasm
  compiler input.src -t compiler/javascript -o output.js
  compiler input.src -p minimal -e ./my-extension.js
  compiler input.src -e ./my-extension.js -r
`);
}

// ============================================================================
// Extension Presets
// ============================================================================

function loadExtensionPreset(preset: ExtensionPreset, loader: ExtensionLoader<any>): void
{
    switch (preset)
    {
        case 'none':
            // No extensions loaded - parser will not recognize anything
            break;

        case 'minimal':
            loader.registerExtension(BaseExtension);
            break;

        case 'basic':
            loader.registerExtension(BaseExtension);
            loader.registerExtension(MathExtension);
            loader.registerExtension(CoreStatementsExtension);
            break;

        case 'full':
            loader.registerExtension(BaseExtension);
            loader.registerExtension(MathExtension);
            loader.registerExtension(LogicExtension);
            loader.registerExtension(CoreStatementsExtension);
            loader.registerExtension(TypeScriptExtension);
            break;
    }
}

// ============================================================================
// Compilation Pipeline
// ============================================================================

/** loads the extensions and builds the compiler the options ask for: one per process, whatever number of programs it compiles */
async function setupCompiler(options: CLIOptions, createLoader: () => CliExtensionLoader): Promise<Compiler<any, any>>
{
    console.log('Starting compilation...');
    console.log(`Target: ${options.target}`);
    console.log(`Extension preset: ${options.preset}`);
    const loader = createLoader();

    // Load extension preset
    loadExtensionPreset(options.preset, loader);

    options.loader = loader;

    // Load extensions from config if provided
    if (options.configPath)
    {
        const results = await loader.loadFromConfig(options.configPath);
        for (const result of results)
        {
            if (result.success)
            {
                console.log(`Loaded extension: ${result.path}`);
            } else
            {
                console.error(`Failed to load extension: ${result.error}`);
            }
        }
    }

    // Load CLI extensions
    if (options.extensions.length > 0)
    {
        const results = await loader.loadFromCLI(options.extensions);
        for (const result of results)
        {
            if (result.success)
            {
                console.log(`Loaded extension: ${result.path}`);
            } else
            {
                console.error(`Failed to load extension: ${result.error}`);
            }
        }
    }

    const results = await loader.loadExtension(options.target);
    if (results.success)
    {
        console.log(`Loaded extension: ${results.path}`);
    } else
    {
        console.error(`Failed to load extension: ${results.error}`);
    }

    // Create compiler instance
    const compiler = new Compiler({
        ...loader.options,
        ...options,
        ...(options.arch === 'wasm32' ? { pointerBytes: 4, cTarget: wasm32Triple } : {}),
        outputPath: options.output,
    });

    const parser = new Parser(compiler.options);
    loader.registerPlugin(parser);

    compiler.options.loader.initializeOptions(compiler.options);

    // the code of the runtime modules is kept across builds: a build runs only their front end
    if (options.cache !== false && options.target === CompilationTarget.LLVM_IR)
    {
        const configuration = options.configPath && fsSync.existsSync(options.configPath) ? fsSync.readFileSync(options.configPath, 'utf8') : '';
        const extensions = options.extensions.map(extension => fsSync.existsSync(extension) ? `${extension} ${fsSync.statSync(extension).mtimeMs}` : extension);
        moduleCache = new DiskModuleCache({
            resumesAfter: 'inferType',
            handles: isRuntimeSource,
            render: output =>
            {
                const serialized = llvmSerialize(output as LLVMIRModule, loader as ExtensionLoader<LLVMIRType>);
                return serialized.success ? serialized.output : undefined;
            },
            configuration: JSON.stringify([compilerArguments(options), configuration, extensions]),
            verify: process.env.PSOT_VERIFY_MODULE_CACHE === '1',
            ...(process.env.PSOT_MODULE_CACHE_DIR ? { directory: process.env.PSOT_MODULE_CACHE_DIR } : {}),
        });
        ModuleScheduler.registerModuleCache(moduleCache);
    }
    return compiler;
}

/** where the code of the runtime modules is kept across builds (`--no-cache`: nowhere) */
let moduleCache: DiskModuleCache | undefined;
/** modules whose IR `boxSignatures` changed since their text was kept */
const changedSinceCached = new WeakSet<object>();

/** the text of a module: kept with its code when it is unchanged since */
function moduleText(ir: LLVMIRModule, loader: ExtensionLoader<LLVMIRType>): ReturnType<typeof llvmSerialize>
{
    const text = changedSinceCached.has(ir) ? undefined : moduleCache?.textOf(ir);
    if (text !== undefined)
        return { success: true, canContinue: true, output: text, diagnostics: [], executedPhases: {} };
    return llvmSerialize(ir, loader);
}

async function runPipeline(options: CLIOptions, createLoader: () => CliExtensionLoader): Promise<number>
{
    const compiler = await setupCompiler(options, createLoader);

    //TODO move the compiler options building elsewhere so we don't have to instantiate a compiler to get options
    const result = ImportResolverAnalyzer.importModule(path.resolve(compiler.options.source), compiler.options);

    return await writeProgram(result, compiler.options, options) ? 0 : 1;
}

/** the modules a program is made of, shared ones included (`CompileSession`) */
type ModuleTable = Map<string, PipelineRunResult<CompiledModuleInfo<any>>>;

/**
 * Reports the diagnostics of a compiled program and writes its output (IR, executable, JavaScript): the second half of a
 * compile. Returns whether the program compiled.
 */
async function writeProgram(result: PipelineRunResult<CompiledModuleInfo<any>>, compilerOptions: { compiledModules?: ModuleTable }, options: CLIOptions, session?: BatchState): Promise<boolean>
{
    // Report warnings
    for (const warning of result.diagnostics)
    {
        console.warn(formatAnalysisError(warning, compilerOptions as never));
    }

    // those of the modules it is made of (the errors of one that failed are reported below)
    const warned = new Set(result.diagnostics);
    for (const module of (compilerOptions.compiledModules ?? new Map()).values())
        if (module.success)
            for (const diagnostic of module.diagnostics)
                if (diagnostic.level === 'warning' && !warned.has(diagnostic))
                {
                    warned.add(diagnostic);
                    console.warn(formatAnalysisError(diagnostic, compilerOptions as never));
                }

    // Check for errors
    // a module that failed is left out of the output: the entry module can succeed without it
    const failed = [...compilerOptions.compiledModules ?? []].filter(([, module]) => !module.success);
    const reported = new Set(result.diagnostics);
    for (const [modulePath, module] of failed)
    {
        console.error(`Failed to compile ${path.relative(process.cwd(), modulePath)}`);
        for (const diagnostic of module.diagnostics)
            if (!reported.has(diagnostic))
            {
                reported.add(diagnostic);
                console.error(formatAnalysisError(diagnostic, compilerOptions as never));
            }
    }

    // Check for errors
    if (!result.success || failed.length)
        return false;

    console.log('Compilation successful!');

    // Handle output based on target
    let compiledModules = compilerOptions.compiledModules;

    // parameters and results of the program's functions are held boxed: one pass over all the modules, before any is written
    if (options.target === CompilationTarget.LLVM_IR)
    {
        const root = path.resolve(options.source!);
        const program = [{ source: root, ir: result.output!.ir as LLVMIRModule }];
        for (const [modulePath, module] of compiledModules ?? [])
            if (path.resolve(modulePath) !== root && module.success && module.output?.ir)
                program.push({ source: modulePath, ir: module.output.ir as LLVMIRModule });
        const takingSlots = functionsTakingSlots(program);
        for (const entry of program)
            if (moduleCache?.textOf(entry.ir) !== undefined && boxesRuntimeModule(entry.ir, takingSlots))
                changedSinceCached.add(entry.ir);
        // a module compiled once for every program is left as it is: a program that changes it gets its own copy
        if (session)
        {
            const copies = new Map(compiledModules);
            for (const entry of program)
                if (session.isShared(entry.source, entry.ir) && boxesRuntimeModule(entry.ir, takingSlots))
                {
                    entry.ir = structuredClone(entry.ir);
                    const record = copies.get(entry.source)!;
                    copies.set(entry.source, { ...record, output: { ...record.output!, ir: entry.ir } });
                }
            compiledModules = copies;
        }
        boxSignatures(program);
        if (options.checkValues)
            for (const { source, ir } of program)
                for (const mix of findJSValueMixes(ir))
                    console.log(`JSValue mix: ${path.relative(process.cwd(), source)} ${mix.in}: ${mix.what}${mix.of ? ` of ${mix.of}` : ''} expects ${mix.expected}`);
    }

    switch (options.target)
    {
        case CompilationTarget.LLVM_IR:
            if (options.object)
                await handleObjectOutput(result.output!.ir! as LLVMIRModule, options, compiledModules as Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>);
            else if (options.run || options.arch)
                await handleNativeOutput(result.output!.ir! as LLVMIRModule, options, compiledModules as Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>, session);
            else
                await handleLLVMOutput(result.output!.ir as LLVMIRModule, options, compiledModules as Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>, session);
            break;
        case CompilationTarget.JavaScript:
            await handleJavaScriptOutput(
                result.output!.generated as JavaScriptOutput,
                options,
                compiledModules as Map<string, PipelineRunResult<CompiledModuleInfo<unknown>>> ?? new Map()
            );
            break;
    }
    return true;
}

async function handleJavaScriptOutput(output: JavaScriptOutput, options: CLIOptions, modules: Map<string, PipelineRunResult<CompiledModuleInfo<unknown>>>): Promise<void>
{
    const sourcePath = path.resolve(options.source!);
    const rootOutput = options.output ?? path.join(path.dirname(sourcePath), `${path.parse(sourcePath).name}.js`);
    await writeJavaScriptOutput(rootOutput, output);

    const sourceDirectory = path.dirname(sourcePath);
    for (const [modulePath, module] of modules)
    {
        if (path.resolve(modulePath) === sourcePath || !module.success || !module.output?.generated)
            continue;
        const relative = path.relative(sourceDirectory, modulePath);
        const moduleOutput = path.join(path.dirname(rootOutput), path.parse(relative).dir, `${path.parse(relative).name}.js`);
        await writeJavaScriptOutput(moduleOutput, module.output.generated as JavaScriptOutput);
    }
}

async function writeJavaScriptOutput(outputPath: string, output: JavaScriptOutput): Promise<void>
{
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const sourceMapPath = `${outputPath}.map`;
    const code = `${output.code}${output.code.endsWith('\n') ? '' : '\n'}//# sourceMappingURL=${path.basename(sourceMapPath)}`;
    await fs.writeFile(outputPath, code);
    await fs.writeFile(sourceMapPath, serializeJavaScriptSourceMap(output.sourceMap, outputPath));
    const declarationPath = outputPath.replace(/\.(?:mjs|cjs|js)$/i, '') + '.d.ts';
    const declarationMapPath = `${declarationPath}.map`;
    const declaration = `${output.declaration}${output.declaration.endsWith('\n') ? '' : '\n'}//# sourceMappingURL=${path.basename(declarationMapPath)}`;
    await fs.writeFile(declarationPath, declaration);
    await fs.writeFile(declarationMapPath, serializeJavaScriptSourceMap(output.declarationMap, declarationPath));
    console.log(`Generated: ${outputPath}`);
    console.log(`Generated: ${sourceMapPath}`);
    console.log(`Generated: ${declarationPath}`);
    console.log(`Generated: ${declarationMapPath}`);
}

function serializeJavaScriptSourceMap(sourceMap: JavaScriptOutput['sourceMap'], outputPath: string): string
{
    const sources = sourceMap.sources.map(source =>
    {
        const sourcePath = path.isAbsolute(source) ? source : path.resolve(source);
        return path.relative(path.dirname(outputPath), sourcePath).split(path.sep).join('/') || path.basename(sourcePath);
    });
    return JSON.stringify({
        version: sourceMap.version,
        file: path.basename(outputPath),
        sourceRoot: '',
        sources,
        names: sourceMap.names,
        mappings: sourceMap.mappings,
    });
}

/** (64 bit: a slot is a 64 bit word kept in a pointer, and the layouts count 8 byte pointers) */
function targetTriple(targetArch: string, runtime: NativeRuntime, wasm: boolean): string
{
    const arch = targetArch === 'arm64' ? 'arm64' : 'x86_64';
    if (wasm)
        return 'wasm64-unknown-unknown';
    if (runtime === 'musl')
        return `${arch}-unknown-linux-musl`;
    return os.platform() === 'darwin' ? `${arch}-apple-macos` : `${arch}-unknown-linux-gnu`;
}

/** what the root module has to define for the `node:os` shim, when the program imports it */
function targetDefinitions(modules: Map<string, unknown>, triple: string): string
{
    return [...modules.keys()].some(modulePath => modulePath.endsWith('node-os.tsn')) ? targetTripleDefinition(triple) : '';
}

async function handleLLVMOutput(ir: LLVMIRModule, options: CLIOptions, modules: Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>, session?: BatchState): Promise<void>
{
    const outputPath = options.output ?? 'out.ll';
    const serialized = llvmSerialize(ir, options.loader!);
    if (!serialized.success)
    {
        console.error(`Serialization failed: ${serialized.diagnostics.map(x => formatAnalysisError(x)).join(', ')}`);
        return;
    }
    await fs.writeFile(outputPath, serialized.output! + targetDefinitions(modules, targetTriple(os.arch(), options.runtime ?? 'libc', false)));
    console.log(`Generated: ${outputPath}`);

    if (modules.size > 0)
    {
        const outputDir = path.dirname(outputPath);
        const modulePaths = writeModuleOutputs(modules, options.loader!, outputDir, options.source, undefined, session);
        for (const modulePath of modulePaths)
        {
            console.log(`Generated module: ${modulePath}`);
        }
    }
}

async function handleNativeOutput(ir: LLVMIRModule, options: CLIOptions, modules: Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>, session?: BatchState): Promise<void>
{
    const wasm = options.arch === 'any';
    const exeFile = options.output ?? (wasm ? 'out.wasm' : 'a.out');

    // Write IR
    const serialized = llvmSerialize(ir, options.loader!);
    if (!serialized.success)
    {
        console.error(`Serialization failed: ${serialized.diagnostics.map(x => formatAnalysisError(x)).join(', ')}`);
        return;
    }

    const targetArch = options.arch === 'x64' || options.arch === 'arm64' ? options.arch : os.arch();
    const cross = !wasm && targetArch !== os.arch();
    const arch = targetArch === 'arm64' ? 'arm64' : 'x86_64';
    // (`-arch` on macOS: a bare `--target` finds no SDK for the other architecture)
    const crossFlags = (triple: string): string => !cross ? '' : os.platform() === 'darwin' ? ` -arch ${arch}` : ` --target=${triple}`;
    const runtime = options.runtime ?? 'libc';
    if (wasm && (options.runtime || libraryLinkFlags(modules.keys()).length > 0))
        throw new Error('WebAssembly output links no C runtime or library: its C functions are imports from "env".');
    if (runtime === 'musl' && os.platform() !== 'linux')
        throw new Error('The musl runtime is supported only when linking on a Linux host.');
    const triple = targetTriple(targetArch, runtime, wasm);

    // Intermediates are private to this invocation: concurrent builds may share a working directory
    const buildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'psot-build-'));
    const llFile = path.join(buildDir, 'out.ll');
    const objFile = path.join(buildDir, 'out.o');
    // bdwgc is not built for musl yet
    const collector = !wasm && options.gc !== false && runtime !== 'musl' ? collectorFiles(targetArch) : undefined;
    const allocating = (llvm: string): string => collector ? useCollectorAllocator(llvm) : llvm;
    await fs.writeFile(llFile, allocating(serialized.output!) + targetDefinitions(modules, triple));

    // Write imported modules
    const modulePathOfFile = new Map<string, string>();
    const moduleLlFiles = writeModuleOutputs(modules, options.loader!, buildDir, options.source, modulePathOfFile, session);
    if (collector)
        for (const moduleLl of moduleLlFiles)
            await fs.writeFile(moduleLl, allocating(await fs.readFile(moduleLl, 'utf8')));

    // Mach-O runs the module initialisers in link order (priorities only count inside one object): dependencies first, root module last
    const rootPath = options.source ? path.resolve(options.source) : undefined;
    const moduleOrder: string[] = [];
    const visitedModules = new Set<string>();
    const visitModule = (modulePath: string): void =>
    {
        if (visitedModules.has(modulePath))
            return;
        visitedModules.add(modulePath);
        const imports = (modules.get(modulePath)?.output as { imports?: unknown } | undefined)?.imports as Record<string, { resolvedPath: string; imports: { typeOnly?: boolean }[] }> | undefined;
        for (const info of Object.values(imports ?? {}))
            if (info.imports.length === 0 || info.imports.some(specifier => !specifier.typeOnly))
                visitModule(info.resolvedPath);
        moduleOrder.push(modulePath);
    };
    // runtime modules the program never imports by name (the string runtime, ...) go first
    for (const modulePath of modulePathOfFile.values())
        if (path.resolve(modulePath) !== rootPath && isRuntimeSource(modulePath))
            visitModule(modulePath);
    for (const modulePath of modulePathOfFile.values())
        visitModule(modulePath);

    // `-O`: every module becomes bitcode and the link optimizes the whole program, so calls into the runtime (boxing, ...)
    // are inlined across modules. `musl-gcc` cannot link bitcode, so there each module is only optimized on its own.
    // (whole-program LTO miscompiles the self-hosted compiler today, see SELF_HOST_DONE.md: it is opt-in with PSOT_LTO=1)
    const lto = !!options.optimize && runtime !== 'musl' && process.env.PSOT_LTO === '1';
    const clangApart = !!options.optimize && !lto && runtime !== 'musl';
    const compileTool = lto || clangApart ? 'clang' : 'llc';
    const compileOptions = lto || clangApart
        ? `-c -O2 ${lto ? '-flto ' : ''}-Wno-override-module --target=${triple}`
        : `${options.optimize ? '-O2 ' : ''}-filetype=obj -mtriple=${triple}`;
    // The link merges the modules into one: their initialisers then run by priority, which counts in compile order, not in dependency order.
    // Renumber them by rank in the link order (the root module, compiled apart, comes last).
    if (lto || wasm)
    {
        const rankOfFile = new Map<string, number>();
        for (const moduleLl of moduleLlFiles)
            rankOfFile.set(moduleLl, Math.max(0, moduleOrder.indexOf(modulePathOfFile.get(moduleLl)!)));
        const renumber = async (file: string, rank: number): Promise<void> =>
        {
            const text = await fs.readFile(file, 'utf8');
            const priorities = [...text.matchAll(/\{ i32 (\d+), void \(\)\* @/g)].map(match => Number(match[1]));
            if (priorities.length === 0)
                return;
            const first = Math.min(...priorities);
            await fs.writeFile(file, text.replace(/\{ i32 (\d+), void \(\)\* @/g, (_, priority) => `{ i32 ${rank * 1000 + Number(priority) - first}, void ()* @`));
        };
        for (const [moduleLl, rank] of rankOfFile)
            await renumber(moduleLl, rank + 1);
        await renumber(llFile, moduleOrder.length + 2);
    }
    const compileObject = async (source: string, object: string): Promise<number> =>
    {
        await inlineMarkedFunctions(source);
        return runCommand(`${compileTool} ${compileOptions} "${source}" -o "${object}"`);
    };

    console.log('Compiling to object file...');
    await compileObject(llFile, objFile);

    const moduleObjFiles: string[] = [];
    for (const moduleLl of moduleLlFiles)
    {
        const moduleObj = moduleLl.replace(/\.ll$/i, '.o');
        moduleObjFiles.push(moduleObj);
        // only the runtime is cached: the program's own modules change from build to build
        if (options.cache !== false && /\/ecmascript-base\//.test(modulePathOfFile.get(moduleLl)!))
            await compileCached({ tool: compileTool, options: compileOptions, inputs: [moduleLl], output: moduleObj, compile: () => compileObject(moduleLl, moduleObj) });
        else
            await compileObject(moduleLl, moduleObj);
    }

    // Link with clang
    console.log('Linking...');
    const objectOfModule = new Map<string, string>();
    for (let i = 0; i < moduleObjFiles.length; i++)
        objectOfModule.set(modulePathOfFile.get(moduleLlFiles[i]!)!, moduleObjFiles[i]!);
    const orderedObjects = moduleOrder.map(modulePath => objectOfModule.get(modulePath)).filter((object): object is string => object !== undefined);
    const allObjects = [...orderedObjects, objFile].map(object => `"${object}"`).join(' ');
    const linker = runtime === 'musl' ? 'musl-gcc' : `clang${crossFlags(triple)}`;
    let collecting = '';
    if (collector)
    {
        const shim = path.join(buildDir, 'gc-shim.o');
        const shimOptions = `-c -O2${crossFlags(triple)}`;
        const compileShim = (): Promise<number> => runCommand(`clang ${shimOptions} -I"${collector.include}" "${collector.shim}" -o "${shim}"`);
        if (options.cache !== false)
        {
            const headers = (await fs.readdir(collector.include, { recursive: true })).filter(name => name.endsWith('.h')).sort();
            await compileCached({ tool: 'clang', options: shimOptions, inputs: [collector.shim, ...headers.map(name => path.join(collector.include, name))], output: shim, compile: compileShim });
        }
        else
            await compileShim();
        collecting = ` "${shim}" "${collector.library}"`;
    }
    // the libraries the program imports (`lib:name`)
    const libraries = libraryLinkFlags(modules.keys()).map(flags => ` ${flags}`).join('');
    if (wasm)
        await runCommand(`wasm-ld -mwasm64 --no-entry --export=main --export-memory --allow-undefined ${allObjects} -o ${exeFile}`);
    else
        await runCommand(`${linker} ${lto ? '-O2 -flto ' : ''}${allObjects}${collecting}${libraries} -o ${exeFile}`);

    // Reached only on success: a failed build leaves its intermediates for inspection
    if (process.env.PSOT_KEEP !== '1')
        await fs.rm(buildDir, { recursive: true, force: true });

    console.log(`Generated ${wasm ? 'WebAssembly' : 'executable'}: ${exeFile}`);

    // Run if requested
    if (options.run)
    {
        console.log('\nRunning:');
        // (resolved, not prefixed with `./`: `-o` may be absolute, and a bare name is not looked up in PATH)
        const exitCode = await runCommand(path.resolve(exeFile));
        console.log(`\nExit code: ${exitCode}`);
    }
}

/**
 * `--object`: the program's modules become one relocatable object (`ld -r`) with no `main`, for a C program to link.
 * `--freestanding` leaves the runtime modules out and fails when the program uses any symbol they define.
 */
async function handleObjectOutput(ir: LLVMIRModule, options: CLIOptions, modules: Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>): Promise<void>
{
    const objectFile = options.output ?? 'out.o';
    const serialized = llvmSerialize(ir, options.loader!);
    if (!serialized.success)
        throw new Error(`Serialization failed: ${serialized.diagnostics.map(x => formatAnalysisError(x)).join(', ')}`);

    const arch = (options.arch === 'x64' ? 'x86_64' : options.arch === 'arm64' ? 'arm64' : os.arch() === 'arm64' ? 'arm64' : 'x86_64');
    const triple = options.arch === 'wasm32' ? wasm32Triple
        : options.arch === 'any' ? 'wasm64-unknown-unknown'
            : os.platform() === 'darwin' ? `${arch}-apple-macos` : `${arch}-unknown-linux-gnu`;

    const buildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'psot-object-'));
    const rootLl = path.join(buildDir, 'out.ll');
    await fs.writeFile(rootLl, serialized.output!);
    const modulePathOfFile = new Map<string, string>();
    const moduleLls = writeModuleOutputs(modules, options.loader!, buildDir, options.source, modulePathOfFile);
    const isRuntime = (file: string): boolean => isRuntimeSource(modulePathOfFile.get(file) ?? '');
    const programLls = [rootLl, ...moduleLls.filter(file => !isRuntime(file))];
    const runtimeLls = moduleLls.filter(isRuntime);

    if (options.freestanding)
    {
        const defined = new Set<string>();
        for (const file of runtimeLls)
            for (const match of (await fs.readFile(file, 'utf8')).matchAll(/^(?:define|@)[^\n@]*@("[^"]+"|[\w.$-]+)/gm))
                defined.add(match[1]!);
        for (const file of programLls)
        {
            const text = await fs.readFile(file, 'utf8');
            for (const match of text.matchAll(/@("[^"]+"|[\w.$-]+)/g))
                if (defined.has(match[1]!))
                {
                    await fs.rm(buildDir, { recursive: true, force: true });
                    const owner = file === rootLl ? options.source : modulePathOfFile.get(file);
                    throw new Error(`Cannot build ${path.basename(options.source ?? 'module')} freestanding: ${path.relative(process.cwd(), owner ?? '')} needs the JS runtime (${match[1]!.replace(/"/g, '')})`);
                }
        }
    }

    const compile = async (file: string): Promise<string> =>
    {
        const object = file.replace(/\.ll$/i, '.o');
        await inlineMarkedFunctions(file);
        const code = await runCommand(`llc ${options.optimize ? '-O2 ' : ''}-filetype=obj -relocation-model=pic -mtriple=${triple} "${file}" -o "${object}"`);
        if (code !== 0)
            throw new Error(`llc failed on ${file}`);
        return object;
    };
    const objects: string[] = [];
    for (const file of options.freestanding ? programLls : [...runtimeLls, ...programLls])
        objects.push(await compile(file));
    // (a WebAssembly object is joined by wasm-ld, which the system `ld` does not read)
    const code = await runCommand(`${options.arch === 'wasm32' || options.arch === 'any' ? 'wasm-ld' : 'ld'} -r ${objects.map(object => `"${object}"`).join(' ')} -o "${objectFile}"`);
    if (code !== 0)
        throw new Error('ld -r failed');
    if (process.env.PSOT_KEEP !== '1')
        await fs.rm(buildDir, { recursive: true, force: true });
    console.log(`Generated object: ${objectFile}`);
}

function writeModuleOutputs(
    modules: Map<string, PipelineRunResult<{ ir: LLVMIRModule }>>,
    loader: ExtensionLoader<LLVMIRType>,
    outputDir: string,
    rootModulePath?: string,
    modulePathOfFile?: Map<string, string>,
    session?: BatchState,
): string[]
{
    const outputs: string[] = [];
    const resolvedRootPath = rootModulePath ? path.resolve(rootModulePath) : undefined;
    for (const [modulePath, module] of modules)
    {
        if (resolvedRootPath && path.resolve(modulePath) === resolvedRootPath)
            continue;
        if (!module.success)
            continue;
        if (!module.output?.ir)
            continue;
        const relative = path.relative(process.cwd(), modulePath);
        const parsedRelative = path.parse(relative);
        const safeName = path.join(parsedRelative.dir, parsedRelative.name).split(path.sep).join('_');
        const moduleOutputPath = path.join(outputDir, `${safeName}.ll`);
        outputs.push(moduleOutputPath);
        modulePathOfFile?.set(moduleOutputPath, modulePath);
        const serialized = session ? session.serialize(modulePath, module.output.ir, loader) : moduleText(module.output.ir, loader);
        if (!serialized.success)
        {
            console.error(`Failed to serialize module ${modulePath}: ${serialized.diagnostics.map(x => formatAnalysisError(x)).join(', ')}`);
            continue;
        }
        fsSync.writeFileSync(moduleOutputPath, serialized.output!);
    }
    return outputs;
}

/**
 * `inline function`: the module marks it `alwaysinline`; `llc` runs no inliner, so LLVM's `opt` does it first
 * (without `opt` the calls stay calls, which gives the same results).
 */
async function inlineMarkedFunctions(file: string): Promise<void>
{
    if (!(await fs.readFile(file, 'utf8')).includes('alwaysinline'))
        return;
    await runCommand(`opt -passes=always-inline -S "${file}" -o "${file}"`).catch(() => undefined);
}

function runCommand(cmd: string): Promise<number>
{
    return new Promise((resolve, reject) =>
    {
        // (a program of a batch writes to its own log)
        const cp = spawn(cmd, { shell: true, stdio: jobLog === undefined ? 'inherit' : ['ignore', jobLog, jobLog] });
        cp.on('exit', (code) =>
        {
            if (code === 0) resolve(code);
            else reject(new Error(`Command failed with code ${code}`));
        });
        cp.on('error', reject);
    });
}

// ============================================================================
// Batch: several programs in one process
// ============================================================================

/** the log file a program of a batch writes its messages and its tools' output to */
let jobLog: number | undefined;

/** what a batch keeps from one program to the next: the runtime compiled once, and its text */
class BatchState
{
    private readonly text = new Map<string, { ir: LLVMIRModule; text: ReturnType<typeof llvmSerialize> }>();

    constructor(readonly session: CompileSession<any>) { }

    /** a module compiled once for every program, as the session holds it */
    isShared(source: string, ir: LLVMIRModule): boolean
    {
        return this.session.sharedModules.get(source)?.output?.ir === ir;
    }

    /** which shared module defines each symbol (function or global), for a shared table of `definedFrom` modules */
    private definitions: Map<string, string> | undefined;
    private definedFrom = 0;

    /**
     * Adds to the program the shared modules that define what its modules declare, until none is missing. A shared module may
     * have found a function of another one already compiled in the shared table, where the program alone would have compiled
     * that module: the program's table must hold it too, or the link misses it.
     */
    completeLinks(options: CompilationOptions<any>): void
    {
        // (the shared table grows as programs need more of the runtime)
        if (!this.definitions || this.definedFrom !== this.session.sharedModules.size)
        {
            this.definitions = new Map();
            this.definedFrom = this.session.sharedModules.size;
            for (const [modulePath, record] of this.session.sharedModules)
            {
                const ir = record.output?.ir as LLVMIRModule | undefined;
                for (const func of ir?.functions ?? [])
                    if (func.blocks.length && func.linkage !== 'internal' && func.linkage !== 'private')
                        this.definitions.set(func.name, modulePath);
                for (const global of ir?.globals ?? [])
                    if (!global.external && !global.internal && !global.private && global.linkage !== 'internal' && global.type.kind !== 'struct')
                        this.definitions.set(global.name, modulePath);
            }
        }
        const modules = options.compiledModules as Map<string, PipelineRunResult<CompiledModuleInfo<any>>>;
        const scheduler = ModuleScheduler.of(options);
        const visited = new Set<string>();
        let added = true;
        while (added)
        {
            added = false;
            for (const [modulePath, record] of [...modules])
            {
                if (visited.has(modulePath) || !record.success)
                    continue;
                visited.add(modulePath);
                const ir = record.output?.ir as LLVMIRModule | undefined;
                const declared = [
                    ...(ir?.functions ?? []).filter(func => !func.blocks.length).map(func => func.name),
                    ...(ir?.globals ?? []).filter(global => global.external).map(global => global.name),
                ];
                for (const name of declared)
                {
                    const definer = this.definitions.get(name);
                    if (definer && !modules.has(definer))
                    {
                        scheduler.advance(definer, 'last', options);
                        added = true;
                    }
                }
            }
        }
    }

    /** the text of a module: a shared one is serialized once */
    serialize(source: string, ir: LLVMIRModule, loader: ExtensionLoader<LLVMIRType>): ReturnType<typeof llvmSerialize>
    {
        if (!this.isShared(source, ir))
            return moduleText(ir, loader);
        const known = this.text.get(source);
        if (known?.ir === ir)
            return known.text;
        const text = moduleText(ir, loader);
        this.text.set(source, { ir, text });
        return text;
    }
}

/** the options a batch's programs must share: they decide the compiler, built once */
function compilerArguments(options: CLIOptions): string
{
    return JSON.stringify([options.target, options.preset, options.configPath, options.extensions]);
}

/** the text of the UTF-8 bytes `bytes[start..end)` */
function decodeUtf8(bytes: number[], start: number, end: number): string
{
    const parts: string[] = [];
    for (let i = start; i < end;)
    {
        const first = bytes[i++]!;
        let code = first;
        const extra = first >= 0xf0 ? 3 : first >= 0xe0 ? 2 : first >= 0xc0 ? 1 : 0;
        if (extra)
            code = first & (0x3f >> extra);
        for (let k = 0; k < extra && i < end; k++)
            code = (code << 6) | (bytes[i++]! & 0x3f);
        parts.push(String.fromCodePoint(code));
    }
    return parts.join('');
}

/**
 * The lines of standard input, one `await` at a time: undefined at the end of the input. It reads with `fs.readSync` (blocking: the
 * compiler has nothing else to do while it waits for its next program), which Node and the native compiler both have; the bytes
 * that arrive while the compiler loads wait in the pipe.
 */
function stdinLineReader(): () => Promise<string | undefined>
{
    const chunk = new Uint8Array(65536);
    let pending: number[] = [];
    let ended = false;
    return async () =>
    {
        for (;;)
        {
            const newline = pending.indexOf(10);
            if (newline >= 0)
            {
                const line = decodeUtf8(pending, 0, newline);
                pending = pending.slice(newline + 1);
                return line;
            }
            if (ended)
            {
                if (!pending.length)
                    return undefined;
                const line = decodeUtf8(pending, 0, pending.length);
                pending = [];
                return line;
            }
            let got = 0;
            try
            {
                got = fsSync.readSync(0, chunk);
            }
            catch (error)
            {
                // a pipe that is not blocking has nothing yet: try again soon
                if ((error as { code?: string }).code !== 'EAGAIN')
                    throw error;
                await new Promise(resolve => setTimeout(resolve, 5));
                continue;
            }
            if (got === 0)
                ended = true;
            else
                for (let i = 0; i < got; i++)
                    pending.push(chunk[i]!);
        }
    };
}

function fileLineReader(lines: string[]): () => Promise<string | undefined>
{
    let next = 0;
    return () => Promise.resolve(lines[next++]);
}

/**
 * Compiles every program `options.batch` lists, in this process: the extensions are loaded and the runtime is compiled once,
 * then each program compiles against it (`CompileSession`). A line of the file is a JSON array of the arguments of one
 * program, as on a command line; the batch's own arguments come first (`-c`, ...). One `psot-batch {...}` line per program
 * says how it went.
 */
async function runBatch(batchArgs: string[], options: CLIOptions, createLoader: () => CliExtensionLoader): Promise<number>
{
    // `--batch -` reads the lines from standard input as they come, so a caller can wait for a program's result
    // before it sends the next one; a file is read whole
    const readLine = options.batch === '-'
        ? stdinLineReader() // (nothing is lost while the compiler loads: what is sent waits in the pipe)
        : fileLineReader((await fs.readFile(options.batch!, 'utf8')).split('\n'));
    const compiler = await setupCompiler(options, createLoader);
    // the runtime is the same for every program: compiled once
    const session = new CompileSession<any>(compiler.options, isRuntimeSource);
    const state = new BatchState(session);

    let allCompiled = true;
    let index = -1;
    for (let line = await readLine(); line !== undefined; line = await readLine())
    {
        if (line.trim() === '')
            continue;
        index++;
        const job = parseArgs([...batchArgs, ...(JSON.parse(line) as string[])]);
        // (arguments a command line would stop at stop the batch too)
        if (job.exitCode !== undefined)
            return job.exitCode;
        const jobStarted = Date.now();
        let success = false;
        let error: string | undefined;
        const console_ = { log: console.log, warn: console.warn, error: console.error };
        if (job.log)
        {
            jobLog = fsSync.openSync(job.log, 'w');
            const write = (...values: unknown[]) => fsSync.writeSync(jobLog!, values.map(value => typeof value === 'string' ? value : String(value)).join(' ') + '\n');
            console.log = write;
            console.warn = write;
            console.error = write;
        }
        try
        {
            if (compilerArguments(job) !== compilerArguments(options))
                throw new Error('a program of a batch cannot change the target, the preset, the config or the extensions');
            if (!job.source)
                throw new Error('no source file');
            job.loader = options.loader!;
            const source = path.resolve(job.source);
            const compiled = session.compile(source, { outputPath: job.output, runtime: job.runtime, optimize: job.optimize, debug: job.debug } as never);
            if (compiled.result.success)
                state.completeLinks(compiled.options);
            success = await writeProgram(compiled.result, compiled.options as never, job, state);
        }
        catch (e)
        {
            error = e instanceof Error ? (e.stack ?? e.message) : String(e);
            console.error('Fatal error:', error);
        }
        finally
        {
            if (jobLog !== undefined)
            {
                fsSync.closeSync(jobLog);
                jobLog = undefined;
                Object.assign(console, console_);
            }
        }
        allCompiled &&= success;
        console.log(`psot-batch ${JSON.stringify({ job: index, source: job.source, success, ms: Date.now() - jobStarted, ...(error ? { error: error.split('\n')[0] } : {}) })}`);
    }
    return allCompiled ? 0 : 1;
}

// ============================================================================
// Main
// ============================================================================

/**
 * `args`: the command line after the program's name. Returns the exit code, for the entry point to set: nothing here calls
 * `process.exit`, which can deadlock Node while it joins its threads.
 */
export async function runCli(args: string[], createLoader: () => CliExtensionLoader): Promise<number>
{
    const options = parseArgs(args);
    if (options.exitCode !== undefined)
        return options.exitCode;

    // Auto-detect compiler.config.json if no config specified
    if (!options.configPath)
    {
        const defaultConfigPath = path.join(process.cwd(), 'compiler.config.json');
        if (await fs.access(defaultConfigPath).then(() => true).catch(() => false))
        {
            options.configPath = defaultConfigPath;
        }
    }

    if (options.batch)
    {
        // the batch's own arguments apply to every program, before the program's
        const batchArgs: string[] = [];
        for (let i = 0; i < args.length; i++)
            if (args[i] === '--batch')
                i++;
            else
                batchArgs.push(args[i]!);
        if (options.configPath && !args.includes('-c') && !args.includes('--config'))
            batchArgs.push('-c', options.configPath);
        return runBatch(batchArgs, options, createLoader);
    }

    // (read first, so that a missing file is the first thing reported)
    if (options.source)
        await fs.readFile(options.source, 'utf-8');
    else
        console.log('No input file provided');

    if (options.importTree)
    {
        if (!options.source)
        {
            console.error('The --import-tree option requires an input file path.');
            return 1;
        }

        const report = await buildImportGraph(path.resolve(options.source));
        console.log(renderImportTree(report));
        return report.cycles.length > 0 ? 1 : 0;
    }

    // Run compilation pipeline
    return runPipeline(options, createLoader);
}

/** reports an error no part of the driver handled, and returns the exit code of the program */
export function reportFatal(err: unknown): number
{
    if (err instanceof Error)
    {
        // an internal error wraps what failed: its message says where, the cause says what in the compiler
        if (err.cause instanceof Error)
            console.error('Fatal error:', `${err.message}\n\nCaused by: ${err.cause.stack ?? err.cause.message}`);
        else
            console.error('Fatal error:', err.stack ?? err.message);
    } else
    {
        console.error('Fatal error:', err);
    }
    return 1;
}
