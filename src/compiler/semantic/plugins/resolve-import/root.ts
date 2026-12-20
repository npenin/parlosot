import { isRuntimeSource } from '../../../../shared/source-root.js';
import { opaqueHandle } from '../type-inference/_types.js';
import { declareExport, declareExportWithImports, importedDeclarationResolver, setImportedDeclarationLoader } from '../type-inference/_declare.js';
/**
 * Import Resolver - Semantic analyzer for multi-file compilation
 * 
 * Discovers import declarations and tracks dependencies.
 * The actual file loading and compilation is done in the compiler's compile method.
 */

import { registerClassModule } from '../type-inference/_inheritance.js';
import { qualifyImportedClasses, qualifyOwnClasses } from './_qualify-classes.js';
import { runtimeDirectory, runtimeFile, runtimeUrl, fileUrlToPath } from '../../../../shared/source-root.js';
import path from 'node:path';
import { platform } from 'node:os';
import fs from 'node:fs';
import type { ClassDeclaration, FunctionDeclaration, Program } from '../../../../parser/statements/index.js';
import type { ImportDeclaration, ImportSpecifier } from '../../../plugins/statements/import-declaration.js';
import { ModuleScheduler } from '../../../module-scheduler.js';
import { isExternalModule } from '../../../external-modules.js';
import { parseLibrarySpecifier } from '../../../../shared/library-specifier.js';
import { injectHostGlobalImports } from './global-imports.js';
import { markBuiltinValues } from './builtin-values.js';
import { isStandardLibrary, StandardLibraries } from '../../../llvm/plugins/stdlib-handler.js';
import { augmentResults, DefaultPipelineContext, PhaseHolder, type PhaseName, type PipelineContext, type PipelineRunResult, type PhaseSupport } from '../../../../pipeline/index.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { ExtensionLoader } from '../../../../shared/extension-loader.js';
import type { CompilationOptions } from '../../../types.js';
import { CompilationTarget } from '../../../types.js';
import { llvmToType, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { FunctionType, Type } from '../type-inference/_types.js';
import type { TypeInferenceContext } from '../../index.js';
import type { SourcePosition } from '../../../../parser/types.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { BinaryExpression } from '../../../../parser/expressions/index.js';
import { reexportImportedNames } from './imported-exports.js';
import type { ExportDeclaration } from '../../../plugins/statements/export-declaration.js';
import type { EnumDeclaration } from '../../../plugins/statements/enum-declaration.js';
import type { TypeAliasDeclaration } from '../../../plugins/ecmascript/type-alias-declaration.js';

/**
 * Info about a discovered import
 */
export interface ImportInfo
{
    /** Original import path from source */
    importPath: string;

    /** Resolved file path */
    resolvedPath: string;

    /** Imported symbols and their aliases */
    imports: ImportSpecifier[];

    position: SourcePosition;
}

interface ImportReference
{
    importPath: string;
    imports: ImportSpecifier[];
}

function getImportReference(node: Record<string, any>): ImportReference | undefined
{
    if (node.statementKind === 'import-declaration' && typeof node.from === 'string')
        return { importPath: node.from, imports: node.imports ?? [] };

    if (node.kind === 'typeRef' && typeof node.modulePath === 'string' && typeof node.name === 'string')
        return { importPath: node.modulePath, imports: [{ name: node.name, alias: undefined, typeOnly: true }] };

    const moduleSpecifier = node.arguments?.[0];
    if (node.type === ExpressionType.CallExpression
        && node.method?.type === ExpressionType.ConstantExpression
        && node.method.value === 'import'
        && moduleSpecifier?.type === ExpressionType.ConstantExpression
        && typeof moduleSpecifier.value === 'string')
    {
        return { importPath: moduleSpecifier.value, imports: [] };
    }
}

function getImportReferences(node: Record<string, any>): ImportReference[]
{
    const references = [getImportReference(node)].filter((reference): reference is ImportReference => !!reference);
    const types = [node.returnType, node.declaredType, node.type, ...(node.parameters ?? []).map((parameter: any) => parameter.type)];
    if (node.type === 'function-declaration' || node.statementKind === 'class-method'
        || node.statementKind === 'variable-declaration' || node.statementKind === 'type-alias-declaration'
        || node.statementKind === 'class-property' || node.statementKind === 'class-accessor')
    {
        for (const type of types)
        {
            const reference = type && typeof type === 'object' ? getImportReference(type) : undefined;
            if (reference)
                references.push(reference);
        }
    }
    return references;
}

function recordImport(context: ImportResolverContext<any>, importPath: string, imports: ImportSpecifier[], position?: SourcePosition): void
{
    const resolvedPath = isExternalModule(importPath, context.options)
        ? importPath
        : resolveImportPath(importPath, context.baseDir ?? process.cwd());
    const importInfo: ImportInfo = {
        importPath,
        resolvedPath,
        imports,
        position: position ?? { line: 0, column: 0, offset: 0 }
    };
    context.discoveredImports ??= [];
    context.discoveredImports.push(importInfo);
    context.options.compiledModules!.get(context.options.source!)!.output!.imports[importPath] = importInfo;
}

function mergeReExports(currentExports: Record<PropertyKey, Type<any>>, importedExports: Record<PropertyKey, Type<any>> | undefined, imports: ImportSpecifier[]): void
{
    if (!importedExports)
        return;

    for (const specifier of imports)
    {
        if (specifier.name === '*')
        {
            for (const [name, value] of Object.entries(importedExports))
            {
                if (name === 'default')
                    continue;
                currentExports[name] = value as Type<any>;
            }
            continue;
        }

        const exportName = specifier.alias ?? specifier.name;
        if (specifier.name in importedExports)
            currentExports[exportName] = importedExports[specifier.name] as Type<any>;
    }
}

export class ImportResolverWalkPlugin implements PhaseSupport<'resolveImport', ImportResolverContext<any>, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode>
{
    can_resolveImport(node: LocatedASTNode): node is LocatedASTNode
    {
        const candidate = node as Record<string, any>;
        return getImportReferences(candidate).length > 0 || candidate.kind === 'typeRef';
    }

    resolveImport(node: LocatedASTNode, context: ImportResolverContext<any>, composer: any): PipelineRunResult<LocatedASTNode>
    {
        const candidate = node as Record<string, any>;
        // memory comes from `new ArrayBuffer(n)`: the C functions that allocate, copy or write through raw addresses are the runtime's alone
        if (candidate.statementKind === 'import-declaration' && candidate.from === 'std:libc' && !isRuntimeSource(context.options.source ?? ''))
            for (const specifier of (candidate.imports ?? []) as ImportSpecifier[])
                if (rawMemoryFunctions.includes(specifier.name))
                    context.reportRecoverableError(`'${specifier.name}' reaches raw memory: use new ArrayBuffer(n) and typed arrays`, candidate.loc?.start);
        for (const reference of getImportReferences(candidate))
            recordImport(context, reference.importPath, reference.imports, candidate.loc?.start);

        if (candidate.type === ExpressionType.CallExpression)
        {
            const callArguments = candidate.arguments;
            if (callArguments)
                for (let argumentIndex = 0; argumentIndex < callArguments.length; argumentIndex++)
                    augmentResults(context, composer.walk(callArguments[argumentIndex]!, context, composer));
        }
        else if (candidate.kind === 'typeRef')
        {
            const children: (Type<any> | undefined)[] = [candidate.base];
            if (candidate.typeArgs)
                for (let typeArgIndex = 0; typeArgIndex < candidate.typeArgs.length; typeArgIndex++)
                    children.push(candidate.typeArgs[typeArgIndex]);
            if (candidate.typeParams)
                for (let typeParamIndex = 0; typeParamIndex < candidate.typeParams.length; typeParamIndex++)
                    children.push(candidate.typeParams[typeParamIndex]);
            for (const child of children)
                if (child && typeof child === 'object' && child.kind === 'typeRef')
                    augmentResults(context, composer.walk(child, context, composer));
        }
        else if (candidate.type === 'function-declaration' || candidate.statementKind === 'class-method')
        {
            if (candidate.body)
                augmentResults(context, composer.walk(candidate.body, context, composer));
        }
        else if (candidate.statementKind === 'variable-declaration' && candidate.initializer)
        {
            augmentResults(context, composer.walk(candidate.initializer, context, composer));
        }
        else if ((candidate.statementKind === 'class-property' || candidate.statementKind === 'class-accessor') && candidate.initializer)
        {
            augmentResults(context, composer.walk(candidate.initializer, context, composer));
        }

        return context;
    }
}

/** host modules implemented in the language itself (shims): the import resolves to a source file */
export const shimModules: Record<string, string> = {
    'node:path': 'node-path.tsn',
    'node:fs': 'node-fs.tsn',
    'node:fs/promises': 'node-fs-promises.tsn',
    'node:process': 'node-process.tsn',
    'node:os': 'node-os.tsn',
    'node:buffer': 'node-buffer.tsn',
    'node:console': 'node-console.tsn',
    'node:crypto': 'node-crypto.tsn',
    'node:url': 'node-url.tsn',
    'node:child_process': 'node-child-process.tsn',
    'fs': 'node-fs.tsn',
    'os': 'node-os.tsn',
};

/** where a relative import ended up (probing the extensions opens up to four files): a source file does not move during a compilation */
const resolvedImports = new Map<string, string>();

export function resolveImportPath(importPath: string, baseDir: string): string
{
    // `std:wasm`: the runtime of the `@wasmInterop` host imports (src/wasm/guest.tsn), written in the language
    if (importPath === 'std:wasm')
        return path.resolve(runtimeDirectory(), '../../../wasm/guest.tsn');

    const shim = shimModules[importPath];
    if (shim)
        return runtimeFile(shim);

    // `lib:name`: a module made from a C header, not a file (ffi/library-modules.ts)
    if (isStandardLibrary(importPath) || importPath.startsWith('lib:') || importPath === 'std:unsafe')
    {
        return importPath;
    }

    // a path to a library or a crate (`./libfoo.a`, `./crate/Cargo.toml`) names the file itself
    const library = parseLibrarySpecifier(importPath);
    if (library)
        return path.resolve(baseDir, library.name) + (library.header === undefined ? '' : `?header=${library.header}`);

    if (importPath.startsWith('file://'))
    {
        try
        {
            return fileUrlToPath(importPath);
        } catch
        {
            return importPath;
        }
    }

    if (importPath.startsWith('./') || importPath.startsWith('../'))
    {
        let resolvedPath = path.resolve(baseDir, importPath);

        if (resolvedPath.endsWith('.js'))
            resolvedPath = resolvedPath.slice(0, -3);

        const known = resolvedImports.get(resolvedPath);
        if (known !== undefined)
            return known;
        const tryExtensions = ['.tsn', '.ts', '.js', '.lang'];
        for (const ext of tryExtensions)
        {
            const pathWithExt = resolvedPath + ext;
            if (fs.existsSync(pathWithExt))
            {
                resolvedImports.set(resolvedPath, pathWithExt);
                return pathWithExt;
            }
        }

        // `./io.js` with no `io.tsn`: a module per platform, `io-darwin.tsn` and `io-linux.tsn` (what differs between them: C
        // constants, struct layouts, symbol names). Programs are built for the system the compiler runs on
        const perPlatform = `${resolvedPath}-${platform()}.tsn`;
        if (fs.existsSync(perPlatform))
        {
            resolvedImports.set(resolvedPath, perPlatform);
            return perPlatform;
        }

        return resolvedPath + '.ts';
    }

    if (importPath.startsWith('/'))
    {
        return importPath;
    }

    return path.resolve(baseDir, importPath);
}

export interface CompiledModuleInfo<TNative>
{
    program: Program;
    exports: Record<PropertyKey, Type<TNative>>;
    imports: Record<string, ImportInfo>;
    /** the names a local declaration is exported under, for the listed ones (`export { f as g }`) */
    publicNames?: Map<string, Set<string>>;
    /** Output of the selected target backend. `ir` remains as the LLVM compatibility field. */
    generated?: unknown;
    ir?: unknown;
    lastPhase?: PhaseName | undefined;
}

export function registerCompiledModule<TType>(
    compiledModules: Map<string, CompiledModuleInfo<TType>> | undefined,
    resolvedPath: string,
    moduleInfo: CompiledModuleInfo<TType>
): void
{
    if (!compiledModules)
        return;

    compiledModules.set(resolvedPath, moduleInfo);
}

/**
 * Context extension for import resolution
 */
export interface ImportResolverContext<TNative> extends PipelineContext<'resolveImport'>
{
    /** Discovered imports to be resolved */
    discoveredImports?: ImportInfo[];

    /** The directory of the current file being compiled */
    baseDir?: string;

    loader: ExtensionLoader<TNative>;

    options: CompilationOptions<TNative>
}

/**
 * Import Resolver semantic analyzer.
 * 
 * Discovers import declarations and registers them for processing.
 * The actual file loading and compilation happens during the compilation phase.
 */
export class ImportResolverAnalyzer
    extends PhaseHolder<LLVMIRType, 'resolveImport', ImportResolverContext<LLVMIRType>, LocatedASTNode, Located & Program, LocatedASTNode>
// implements SemanticAnalyzer<TType, ImportResolverContext>
{
    public readonly phaseRoot = 'resolveImport';

    constructor()
    {
        super('resolveImport');
    }

    firstTimeInitialize(loader: ExtensionLoader<LLVMIRType>): void
    {
        super.firstTimeInitialize(loader);
        this.pluginOverrideRegistry.registerPlugin({
            can_resolveImport(node): node is BinaryExpression
            {
                return node && 'type' in node && node.type === 'binary' && (node as BinaryExpression<any>).operator === 'as';
            },
            resolveImport(node: BinaryExpression, context, composer)
            {
                return composer.resolveImport(node.left, context, composer);
            }
        });
        this.pluginOverrideRegistry.registerPlugin({
            can_resolveImport(node): node is ExportDeclaration
            {
                return node && 'statementKind' in node && node.statementKind === 'export-declaration' && 'declaration' in node && typeof node.declaration === 'object' && node.declaration !== null;
            },
            resolveImport(node: ExportDeclaration, context, composer)
            {
                const declaration = node.declaration;
                if (!declaration)
                    return context;

                if ('statementKind' in declaration)
                {
                    switch (declaration.statementKind)
                    {
                        case 'import-declaration':
                            recordImport(context, (declaration as ImportDeclaration).from, (declaration as ImportDeclaration).imports, node.loc?.start);
                            {
                                const importedFrom = (declaration as ImportDeclaration).from;
                                const currentModule = context.options.compiledModules!.get(context.options.source!)!;
                                if (!isExternalModule(importedFrom, context.options))
                                {
                                    const importedModule = ModuleScheduler.of(context.options).advance(resolveImportPath(importedFrom, context.baseDir ?? path.dirname(context.options.source ?? process.cwd())), context.currentPhase, context.options);
                                    if (importedModule.success)
                                        mergeReExports(currentModule.output!.exports, importedModule.output?.exports, (declaration as ImportDeclaration).imports);
                                }
                            }
                            break;
                        case 'enum-declaration':
                        {
                            const enumDeclaration = declaration as EnumDeclaration;
                            const enumMembers = new Map<string, number | string>();
                            for (const member of enumDeclaration.members)
                                enumMembers.set(member.name, member.value ?? 0);
                            const moduleExports = context.options.compiledModules!.get(context.options.source!)!.output!.exports as Record<string, any>;
                            moduleExports[enumDeclaration.name] = { kind: 'enum', name: enumDeclaration.name, members: enumMembers };
                            break;
                        }
                        case 'interface-declaration':
                        case 'class-declaration':
                            {
                                // the signature-only declaration (members from annotations); the full inference replaces it
                                const currentExports = context.options.compiledModules!.get(context.options.source!)!.output!;
                                const declared = declareExportWithImports(context.options as never, context.options.source!, currentExports.program as never, (declaration as ClassDeclaration<LLVMIRType>).name);
                                if (declared?.kind === 'class')
                                    registerClassModule(declared.name, context.options.source!);
                                if (declared)
                                    (currentExports.exports as Record<string, any>)[(declaration as ClassDeclaration<LLVMIRType>).name] = declared;
                            }
                            break;
                        case 'function-declaration':
                        case 'type-alias-declaration':
                            // (context.options.compiledModules!.get(context.options.source!)!.output!.exports as Record<string, any>)[(declaration as FunctionDeclaration<LLVMIRType> | ClassDeclaration<LLVMIRType> | EnumDeclaration | TypeAliasDeclaration<LLVMIRType>).name] = {
                            //     kind: declaration.statementKind,
                            //     name: (declaration as FunctionDeclaration<LLVMIRType> | ClassDeclaration<LLVMIRType> | EnumDeclaration | TypeAliasDeclaration<LLVMIRType>).name
                            // };
                            break;
                    }
                }
                else

                    switch (declaration.type)
                    {
                        case 'function-declaration':
                            // (`export default function f` is known as `default`)
                            (context.options.compiledModules!.get(context.options.source!)!.output!.exports as Record<string, any>)[node.exports?.[0]?.alias ?? (declaration as FunctionDeclaration<LLVMIRType> | ClassDeclaration<LLVMIRType>).name] = {
                                kind: 'function',
                                parameters: (declaration as FunctionDeclaration<LLVMIRType>).parameters.map(p => ({
                                    ...p,
                                    // an unannotated parameter (`memo = new Map()`) is typed by its default once the body is inferred: until then, unknown; and it may be left out
                                    type: p.declaredType ?? { kind: 'primitive', name: 'unknown' } as Type<LLVMIRType>,
                                    optional: !!p.optional || (p as { initializer?: unknown }).initializer !== undefined
                                })),
                                returnType: (declaration as FunctionDeclaration<LLVMIRType>).returnType!
                            }
                            break;
                    }

                return context;
            }
        });
        this.pluginOverrideRegistry.registerPlugin(new ImportResolverWalkPlugin());
    }

    createContext(context: PipelineContext<any>, loader: ExtensionLoader<Type<LLVMIRType>>, options: CompilationOptions<Type<LLVMIRType>>): ImportResolverContext<Type<LLVMIRType>>
    {
        return Object.assign(new DefaultPipelineContext(context.currentPhase, context.executedPhases), { loader, options });
    }

    can_resolveImport(node: LocatedASTNode): node is Located & Program
    {
        return 'statementKind' in node && node.statementKind == 'program';
    }

    resolveImport(node: Located & (Program), context: ImportResolverContext<LLVMIRType>): PipelineRunResult<LocatedASTNode>
    {
        if (!this.can_resolveImport(node))
        {
            return context;
        }

        // Initialize context if needed
        context.discoveredImports ??= [];
        if (!context.baseDir)
        {
            context.baseDir = context.options.source ? path.dirname(context.options.source) : process.cwd();
        }

        // (before the implicit imports are added: a name the program imports itself is not the built-in)
        if (context.options.target !== CompilationTarget.JavaScript && (!context.options.source?.startsWith(runtimeDirectory()) || /\/node-[a-z]+\.tsn$/.test(context.options.source)))
            markBuiltinValues(node);
        injectHostGlobalImports(
            node,
            context.options.source,
            runtimeDirectory(),
            !!context.options.compiledModules?.get(context.options.source!)?.output,
            context.options.target === CompilationTarget.JavaScript
        );
        if (context.options.target !== CompilationTarget.JavaScript)
            reexportImportedNames(node as never);
        for (const statement of node.statements)
        {
            augmentResults(context, this.walk(statement, context, this));
        }

        // the imports found are brought to this phase (parsed, their own imports discovered and their exports declared);
        // what they must reach before the later phases run is declared by those phases (`PipelinePhaseConfig.imports`)
        const scheduler = ModuleScheduler.of(context.options);
        for (const discovered of context.discoveredImports)
        {
            if (isExternalModule(discovered.importPath, context.options))
                continue;
            const mdule = scheduler.advance(discovered.resolvedPath, context.currentPhase, context.options);
            if (!mdule.success && mdule.diagnostics.length === 1 && mdule.diagnostics[0]!.code === discovered.resolvedPath)
                context.reportRecoverableError(`No module found for import: ${discovered.importPath}`, discovered.position);
            augmentResults(context, mdule);
        }
        // (the modules are parsed now, and each named its own classes then: what this module imports is named the same way)
        qualifyImportedClasses(node, context.baseDir ?? process.cwd(), (from, baseDir) =>
        {
            if (isExternalModule(from, context.options))
                return undefined;
            const resolved = resolveImportPath(from, baseDir);
            const program = context.options.compiledModules?.get(resolved)?.output?.program;
            return program ? { program, dir: path.dirname(resolved) } : undefined;
        });

        if (!context.success)
            return context;

        return context.pass(node);
    }

    /** brings a module to the last phase of the compilation (a facade over the module scheduler, for plugins that need an imported module on demand) */
    public static importModule<TNative>(absolutePath: string, options: CompilationOptions<TNative>): PipelineRunResult<CompiledModuleInfo<TNative>>
    {
        return ModuleScheduler.of(options).advance(absolutePath, 'last', options);
    }

    /**
     * Resolve an import path relative to the base directory
     */
    private resolveImportPath(importPath: string, baseDir: string): string
    {
        return resolveImportPath(importPath, baseDir);
    }
}
// the declaration pass (a lazily built `exports`) resolves what a module imports through this: the importer's own import statements may never have
// been resolved (a module reached only through type-only imports is parsed, not resolved)
setImportedDeclarationLoader((options, importerSource, from, exportedName) =>
{
    if (isExternalModule(from, options))
        return undefined;
    const target = resolveImportPath(from, path.dirname(importerSource));
    // a declaration needs the module parsed, never run: advancing its pipeline here would compile it in the middle of another module's inference
    const loaded = ModuleScheduler.of(options as CompilationOptions<any>).advance(target, 'parse', options as CompilationOptions<any>);
    return loaded.output?.exports?.[exportedName];
});

// a class has a name of its own in the whole compilation (two modules may declare `Node`): the module is renamed right after it is parsed
ModuleScheduler.registerParsedHook((modulePath, program, modules) => qualifyOwnClasses(program, modulePath, modules));

/**
 * `std:unsafe` (as Go's `unsafe` package): the `Pointer` C hands to a callback, and `slice(View, pointer, length)`, a typed array view of the
 * `length` elements the pointer points at, which the code vouches for. (`slice` is rewritten into `View.overPointer(pointer, length)`
 * before inference: `_monomorphize.ts`.)
 */
ModuleScheduler.registerVirtualModules({
    handles: modulePath => modulePath === 'std:unsafe',
    create(_modulePath, options)
    {
        return {
            success: true,
            canContinue: true,
            diagnostics: [],
            executedPhases: {},
            output: {
                imports: {},
                lastPhase: options.phases[options.phases.length - 1]!,
                program: { statementKind: 'program', statements: [] },
                exports: { Pointer: opaqueHandle('Pointer'), slice: { kind: 'primitive', name: 'any' } },
            }
        } as never;
    }
});

/** the `std:libc` functions only the runtime's own modules may import */
const rawMemoryFunctions = ['malloc', 'calloc', 'realloc', 'free', 'memcpy', 'strcpy', 'strcat', 'gets'];

/** `std:libc` and the other standard libraries are not files: their module is built from their declarations */
ModuleScheduler.registerVirtualModules({
    handles: modulePath => modulePath in StandardLibraries,
    create(modulePath, options)
    {
        const library = StandardLibraries[modulePath as keyof typeof StandardLibraries];
        const noLocation = { start: { offset: 0, line: 0, column: 0 }, end: { offset: 0, line: 0, column: 0 } };
        // (loops, not `Object.fromEntries(..map(..))`: the natively compiled dialect has neither)
        const libraryEntries = Object.entries(library) as [string, any][];
        const programStatements: any[] = [];
        const libraryExports: Record<string, any> = {};
        for (const [libraryName, entry] of libraryEntries)
        {
            programStatements.push({
                statementKind: 'export-declaration',
                declaration: {
                    type: 'function-declaration',
                    exported: true,
                    name: libraryName,
                    generic: undefined,
                    isAsync: entry.isAsync,
                    parameters: entry.parameters,
                    body: { statementKind: 'block', statements: [], loc: noLocation },
                    returnType: llvmToType(entry.returnType),
                    loc: noLocation
                } as Located & FunctionDeclaration<Type<LLVMIRType>>
            });
        }
        // (every standard library is exposed with the declarations of `std:libc`, as before)
        const libcEntries = Object.entries(StandardLibraries['std:libc']) as [string, any][];
        for (const [libcName, entry] of libcEntries)
        {
            const parameters: any[] = [];
            for (let parameterIndex = 0; parameterIndex < entry.parameters.length; parameterIndex++)
                parameters.push({ ...entry.parameters[parameterIndex], type: { kind: 'native', native: entry.parameters[parameterIndex].type } });
            libraryExports[libcName] = { kind: 'function', parameters, returnType: { kind: 'native', native: entry.returnType } } as FunctionType<any>;
        }
        // (the handle `fopen` gives, `FILE*`)
        libraryExports['FILE'] = opaqueHandle('FILE');
        return {
            success: true,
            canContinue: true,
            diagnostics: [],
            executedPhases: {},
            output: {
                imports: {},
                lastPhase: options.phases[options.phases.length - 1]!,
                program: {
                    statementKind: 'program',
                    statements: programStatements
                },
                exports: libraryExports
            }
        } as never;
    }
});
