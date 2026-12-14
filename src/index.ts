import type { PipelineDiagnostic } from './pipeline/index.js';

export { InfixPlugin } from './parser/plugins/infix-plugin.js';
export * from './parser/expressions/index.js';
export * from './shared/extensions.js';
export * from './shared/compile-to-llvm.js';
export { llvmSerialize } from './shared/llvm-serialize.js';
export * from './shared/import-cycle-tool.js';
export * from './pipeline/index.js';
/**
 * Main entry point for the dynamic compiler.
 * 
 * This demonstrates the extensible compiler architecture with:
 * - Dynamic plugin loading for expressions (existing system)
 * - Statement plugins for control flow
 * - Semantic analyzers for ownership/lifetime
 * - Multi-target code generation
 */

// Extension system
export
{
    BaseExtension,
    MathExtension,
    LogicExtension,
    CoreStatementsExtension,
    TypeScriptExtension,
    createLLVMExtension,
    type ExtensionPreset
} from './extensions/index.js';

// Compiler system
export
{
    Compiler,
    CompilationTarget,
    type Extension,
    ExtensionLoader,
} from './compiler/index.js';

// Parser
export { Parser } from './parser/parser.js';
export type { SourcePosition, SourceSpan } from './parser/types.js';


// function formatLocation(line?: number, column?: number): string
// {
//     if (typeof line === 'number' && typeof column === 'number')
//     {
//         return ` at line ${line}, column ${column}`;
//     }

//     if (typeof line === 'number')
//     {
//         return ` at line ${line}`;
//     }

//     return '';
// }

// export function formatAnalysisError(error: PipelineDiagnostic): string
// {
//     const label = error.code ? `[${error.phase}] ${error.code}: ${error.message}` : error.message;
//     return `${label}${formatLocation(error.span?.start.line, error.span?.start.column)}:${formatLocation(error.span?.end.line, error.span?.end.column)}\n${error.stack ?? ''}`;
// }
