import type { CompilationOptions, CompilationTarget } from '../compiler/types.js';
import type { Expression, ExpressionLite } from '../parser/expressions/expression.js';
import type { Statement } from '../parser/statements/index.js';
import type { AstPlugin } from './ast-plugin.js';
import type { ExtensionMetadata, LocatedASTNode } from './extensions.js';
import type { CodeGenContext } from './CodeGenContext.js';
import type { ISemanticContext } from './ISemanticContext.js';
import type { PhasePlugin, PipelineContext } from '../pipeline/types.js';
import type { IEmitPlugin } from '../compiler/llvm/index.js';
import type { ExtensionLoader } from './extensions/extension-loader.js';

// ============================================================================
// Code Generation Extensions
// ============================================================================
/**
 * Extension for code generation to different targets.
 */

export type CodeGenerator<TType, TContext extends CodeGenContext<any, TType>, TOutput, TRoot extends IEmitPlugin<TOutput, LocatedASTNode, TContext, any>> =
    IEmitPlugin<TOutput, LocatedASTNode, TContext, TRoot> &
    {
        createContext(context: PipelineContext<any>, loader: ExtensionLoader<TType>, options: CompilationOptions<TType>): CodeGenContext<any, TType>;
        readonly supportedTargets: CompilationTarget[];

        /**
         * Initialize the generator.
         */
        initialize(loader: ExtensionLoader<TType>): void;

        dispose?(): void | Promise<void>;
    }
