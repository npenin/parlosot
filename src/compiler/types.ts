/**
 * Core type definitions for the extensible compiler.
 * Integrates with existing expression system.
 * 
 * NOTE: This file is generator-agnostic. LLVM-specific type information
 * (llvmType field) is optional and handled by the LLVM extension.
 */

import type { PhaseName, PipelineRunResult } from "../pipeline/types.js";
import type { ExtensionLoader } from "../core/extension-loader/extension-loader.js";
import type { OperatorRegistry } from "../shared/operator-registry.js";
import type { CompiledModuleInfo } from "./semantic/plugins/resolve-import/root.js";


// Type alias for statement results (LLVM-specific, for backwards compatibility)
// This should eventually be moved to the LLVM extension
export interface LLVMStatementResult
{
    hasTerminator: boolean;
    value?: string;
}

// ============================================================================
// Compilation Target
// ============================================================================

export enum CompilationTarget
{
    // /** WebAssembly for browser/web runtime */
    // Web = 'wasm',
    // /** Native x86_64 executable */
    // X64 = 'x64',
    // /** Native ARM64 executable */
    // ARM64 = 'arm64',
    /** LLVM IR (intermediate) */
    LLVM_IR = 'compiler/llvm',
    /** JavaScript modules with a companion TypeScript declaration file */
    JavaScript = 'compiler/javascript',
}

export type NativeRuntime = 'libc' | 'musl';

export interface CompilationOptions<TNative>
{
    target: CompilationTarget | null;
    runtime?: NativeRuntime;
    /** the width of a pointer on the target (and of `size_t`, `long`): 8 unless it is a 32 bit target (`--arch wasm32`) */
    pointerBytes?: number;
    /** the clang target a C header is read for, when it is not this machine (`--arch wasm32`) */
    cTarget?: string;
    /** `--object`: the output is linked by C, so what the program exports keeps its source name */
    object?: boolean;
    optimize?: boolean;
    debug: boolean;
    outputPath?: string | undefined;
    loader: ExtensionLoader<TNative>;
    /** Generate script mode (main function) */
    isScript?: boolean;
    /** the run parses one module of `compiledModules` for its `ModuleScheduler`: the parser records the program in that table */
    scheduledParse?: boolean;
    /** Entry point function name (default: 'main') */
    entryPoint?: string;
    phases: PhaseName[];
    /** the full phase list of the compilation when `phases` was cut down (a resumed module runs only the phases it still lacks) */
    allPhases?: PhaseName[];
    source: string;
    operators?: OperatorRegistry<TNative>
    compiledModules?: Map<string, PipelineRunResult<CompiledModuleInfo<TNative>>>;
}
