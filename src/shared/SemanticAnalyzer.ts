import type { Program, Statement } from '../parser/statements/index.js';
import type { SemanticPhase } from './SemanticPhase.js';
import type { ISemanticContext } from './ISemanticContext.js';
import type { ASTWalkerPlugin } from '../compiler/semantic/ast-walker-plugin.js';
import type { ExtensionLoader } from './extensions/extension-loader.js';
import type { PipelineRunResult } from '../pipeline/types.js';
import type { ASTNode, Located, LocatedASTNode } from './extensions.js';
import type { ExpressionLite } from '../parser/expressions/index.js';

export type AnalysisResult = PipelineRunResult<LocatedASTNode>;

// ============================================================================
// Semantic Analysis Extensions
// ============================================================================
/**
 * Base interface for semantic analysis extensions.
 */

export interface SemanticAnalyzer<
    TType = string,
    TContext extends ISemanticContext<TType> = ISemanticContext<TType>,
    TSemanticAnalyzer extends SemanticAnalyzer<TType, TContext, TSemanticAnalyzer> = SemanticAnalyzer<TType, TContext, any>>
    extends
    ASTWalkerPlugin<TType, TContext, ASTNode, LocatedASTNode, ExpressionLite>
{
    // readonly priority: number;

    /**
     * Initialize the analyzer.
     */
    initialize?(loader: ExtensionLoader<TType>): void | Promise<void>;

    /**
     * Called after all nodes have been analyzed.
     */
    finalize?(context: TContext): PipelineRunResult<void>;

    dispose?(): void | Promise<void>;
}
