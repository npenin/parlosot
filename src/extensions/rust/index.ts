/**
 * Rust, as an extension: a subset of the language, compiled to what `rustc` itself generates in a debug build for
 * `aarch64-apple-darwin`. Anything outside the subset is an error. See `RUST_PLAN.md`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Compiler } from '../../compiler/compiler.js';
import type { LLVMIRModule } from '../../llvm-adapter/llvm-ir-ast.js';
import { Parser } from '../../parser/parser.js';
import { InfixPlugin, PrefixPlugin } from '../../parser/plugins/index.js';
import { formatAnalysisError } from '../../pipeline/types.js';
import { type Extension, ExtensionLoader } from '../../core/extension-loader/extension-loader.js';
import { llvmSerialize } from '../../shared/llvm-serialize.js';
import { operatorPlugin } from '../../shared/operator-registry.js';
import { createInstructionRenderPlugins } from '../../compiler/llvm/render-plugins.js';
import { checkPlugins, checkRoot } from './check.js';
import { emitPlugins, type RustOptions } from './emit.js';
import { mirPlugins, mirRoot } from './mir.js';
import { rustOperators } from './operators.js';
import { allocatorModule } from './start.js';
import { crateOptions } from './flags.js';
import { cratePath } from './symbols.js';
import { createSyntaxPlugins } from './syntax.js';
import type { Toolchain } from './toolchain.js';

export { findToolchain, type Toolchain } from './toolchain.js';
export { cratePath } from './symbols.js';

export const createRustExtension = (options: RustOptions): Extension<any> => ({
    metadata: { name: 'rust', version: '0.1.0', description: 'A subset of Rust, compiled as rustc does' },
    phases: (['parse', 'inferType', 'llvm-lower', 'emit'] as const).map(name => ({ name, enabled: true })),
    plugins: [...createSyntaxPlugins(options.crate), new InfixPlugin(), new PrefixPlugin(), operatorPlugin(...rustOperators), checkRoot(cratePath(options.crateName, options.toolchain.version), options.crate), ...checkPlugins, mirRoot(), ...mirPlugins, ...emitPlugins(options),
        ...createInstructionRenderPlugins()] as any,
});

/** the name `rustc` gives the crate of a file */
export const crateNameOf = (sourcePath: string): string => path.basename(sourcePath, '.rs').replaceAll('-', '_');

export interface RustOutput { program: string; allocator: string; /** a library: only checked */ library: boolean }

/** the LLVM IR of a program, and of the allocator module that goes with it; throws the diagnostics of a program it cannot compile */
export function compileRust(source: string, sourcePath: string, toolchain: Toolchain, flags: string[] = []): RustOutput
{
    const crate = crateOptions(flags);
    if (!/^\w+$/.test(crateNameOf(sourcePath)))
        throw new Error(`invalid character in crate name: '${crateNameOf(sourcePath)}'`);
    const loader = new ExtensionLoader<any>();
    loader.registerExtension(createRustExtension({ toolchain, source, sourcePath, crateName: crateNameOf(sourcePath), crate }));
    const compiler = new Compiler<any, LLVMIRModule>({ loader, source: sourcePath });
    // (the compiler does this only for a loader it made)
    loader.initializeOptions(compiler.options);
    loader.registerPlugin(new Parser(compiler.options, /[A-Za-z_][A-Za-z0-9_]*/g));
    const result = compiler.compile(source, sourcePath);
    if (!result.success || !result.output)
        throw new Error(result.diagnostics.map(diagnostic => formatAnalysisError(diagnostic)).join('\n') || 'the compilation failed');
    const text = (module: LLVMIRModule): string =>
    {
        const rendered = llvmSerialize(module, loader);
        if (!rendered.success)
            throw new Error(rendered.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
        return rendered.output!;
    };
    return { program: text(result.output), allocator: text(allocatorModule(toolchain, result.output)), library: crate.crateType !== undefined && crate.crateType !== 'bin' };
}

export function assemble(ir: string, object: string): void
{
    execFileSync('llc', ['-O0', '-filetype=obj', '-o', object], { input: ir, stdio: ['pipe', 'ignore', 'pipe'] });
}

/** `rustc <sourcePath> -o <output>`: run from the same folder, with the same names, it writes the same bytes */
export function buildRust(sourcePath: string, output: string, toolchain: Toolchain, flags: string[] = []): void
{
    const ir = compileRust(readFileSync(sourcePath, 'utf8'), sourcePath, toolchain, flags);
    if (ir.library)
        throw new Error('building a library is not supported');
    const directory = mkdtempSync(path.join(tmpdir(), 'psot-rust-'));
    try
    {
        const objects = (['program', 'allocator'] as const).map(name =>
        {
            const object = path.join(directory, `${name}.o`);
            assemble(ir[name], object);
            return object;
        });
        const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim();
        execFileSync('cc', [...objects, ...toolchain.libraries, '-lSystem', '-lc', '-lm', '-arch', 'arm64', '-mmacosx-version-min=11.0.0', '-o', output,
            '-Wl,-dead_strip', '-nodefaultlibs'], { env: { ...process.env, SDKROOT: sdk, ZERO_AR_DATE: '1', LC_ALL: 'C' }, stdio: ['ignore', 'ignore', 'pipe'] });
    }
    finally
    {
        rmSync(directory, { recursive: true, force: true });
    }
}
