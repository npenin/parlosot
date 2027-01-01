/**
 * Compiler module exports.
 * 
 * The compiler core is generator-agnostic. Code generators (LLVM, WebAssembly, etc.)
 * are pluggable extensions that implement the CodeGenerator interface.
 * 
 * See docs/generator-architecture.md for details on the plugin architecture.
 */

// Core types (generator-agnostic)
export * from './types.js';
export type {
    ExtensionMetadata,
    CompilerExtension
} from '../shared/extensions.js';

// Compiler core (generator-agnostic)
export * from './compiler.js';
export * from './compile-session.js';
export * from '../core/extension-loader/extension-loader.js';

// LLVM-specific exports
// NOTE: These are LLVM-specific plugins. Other generators will have their own.
// In a fully decoupled architecture, these might be moved to a separate
// 'llvm-generator' package, but they're exported here for convenience.
export
{
    // InfixOperatorPlugin,
    // PrefixOperatorPlugin,
    // SuffixOperatorPlugin,
    // AdditionOperatorPlugin,
    // SubtractionOperatorPlugin,
    // MultiplicationOperatorPlugin,
    // DivisionOperatorPlugin,
    // ModuloOperatorPlugin,
    // EqualOperatorPlugin,
    // NotEqualOperatorPlugin,
    // LessThanOperatorPlugin,
    // GreaterThanOperatorPlugin,
    // LessThanOrEqualOperatorPlugin,
    // GreaterThanOrEqualOperatorPlugin,
    // LogicalAndOperatorPlugin,
    // LogicalOrOperatorPlugin,
    // BitwiseAndOperatorPlugin,
    // BitwiseOrOperatorPlugin,
    // BitwiseXorOperatorPlugin
} from './plugins/index.js';

// Semantic analysis (LLVM-specific for now)
export * from './semantic/index.js';

// Code generation (register LLVM generator here)
// NOTE: LLVMStatementResult is exported from both types.ts and codegen/index.js,
// but they're the same type so it's safe to use whichever is available
// import type { LLVMStatementResult as LLVMStatementResultCodegen } from './llvm/index.js';
// export type { LLVMStatementResultCodegen as LLVMStatementResult };
// export * from './llvm/index.js';

