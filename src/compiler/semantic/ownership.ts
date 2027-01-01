/**
 * Ownership and lifetime semantic analyzers (Rust-like semantics).
 */

import { OwnershipHeldReferenceWalkerPlugin } from './walkers/ownership/held-reference.js';
import type { ISemanticContext } from '../../shared/ISemanticContext.js';
import type { ExpressionLite } from '../../parser/expressions/expression.js';
import { ExpressionType } from '../../parser/expressions/expression-type.js';
import type { ParameterExpression } from '../../parser/expressions/parameter-expression.js';
import type { BlockStatement, ExpressionStatement, Program, Statement } from '../../parser/statements/index.js';
import type { AnalysisResult, SemanticAnalyzer } from '../../shared/SemanticAnalyzer.js';
import type { PipelineRunResult } from '../../pipeline/types.js';
import { PhaseHolder } from '../../pipeline/types.js';
import type { ExtensionLoader } from '../../core/extension-loader/extension-loader.js';
import { OwnershipVariableDeclarationWalkerPlugin } from './walkers/ownership/variable-declaration.js';
import { OwnershipBlockStatementWalkerPlugin } from './walkers/ownership/block.js';
import { OwnershipIfStatementWalkerPlugin } from './walkers/ownership/if-statement.js';
import { OwnershipWhileStatementWalkerPlugin } from './walkers/ownership/while-statement.js';
import { OwnershipReturnStatementWalkerPlugin } from './walkers/ownership/return-statement.js';
import { OwnershipExpressionStatementWalkerPlugin } from './walkers/ownership/expression-statement.js';
import { OwnershipBinaryExpressionWalkerPlugin } from './walkers/ownership/binary.js';
import { OwnershipUnaryExpressionWalkerPlugin } from './walkers/ownership/unary.js';
import { OwnershipCallExpressionWalkerPlugin } from './walkers/ownership/call.js';
import { OwnershipAssignmentExpressionWalkerPlugin } from './walkers/ownership/assignment.js';
import type { Located, LocatedASTNode } from '../../shared/extensions.js';
import { augmentResults } from '../../pipeline/runner.js';
import type { UnaryExpression } from '../../parser/expressions/index.js';

// ============================================================================
// Ownership Analyzer
// ============================================================================

/**
 * Analyzes ownership semantics similar to Rust's ownership model.
 * 
 * Rules enforced:
 * 1. Each value has exactly one owner
 * 2. When the owner goes out of scope, the value is dropped
 * 3. Values can be borrowed (immutably or mutably)
 * 4. Only one mutable borrow OR any number of immutable borrows at a time
 */
export interface OwnershipContext<TType> extends ISemanticContext<TType, 'ownership'> { }

export class OwnershipAnalyzer<TType>
    extends PhaseHolder<TType, 'ownership', OwnershipContext<TType>, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode, Located & (ExpressionLite), OwnershipAnalyzer<TType>>
    implements SemanticAnalyzer<TType, OwnershipContext<TType>>
{
    constructor()
    {
        super('ownership')
    }
    //     // readonly phases = ['ownership'] as const;
    // readonly phase = SemanticPhase.Ownership;
    readonly priority = 100;

    firstTimeInitialize(loader: ExtensionLoader<TType>): void
    {
        super.firstTimeInitialize(loader);
        this.pluginOverrideRegistry.registerPlugin(new OwnershipVariableDeclarationWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipBlockStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipIfStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipWhileStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipReturnStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipExpressionStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipBinaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipUnaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipCallExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipAssignmentExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new OwnershipHeldReferenceWalkerPlugin());
    }

    can_ownership(node: LocatedASTNode, context: ISemanticContext<TType>): node is Located & (Program<Located & Statement>)
    {
        return context.currentPhase == 'ownership' && 'statementKind' in node && node.statementKind === 'program';
    }

    ownership(node: LocatedASTNode, context: OwnershipContext<TType>, composer?: any, previous?: Located & (ExpressionLite)): PipelineRunResult<LocatedASTNode>
    {
        composer ??= this;
        if ('statementKind' in node && node.statementKind === 'program')
        {
            return this.analyzeProgram(node as Located & (Program<Located & Statement>), context);
        }

        return super.walk(node, context, composer, previous);
    }

    analyzeProgram(program: Located & (Program<Located & Statement>), context: OwnershipContext<TType>): PipelineRunResult<Located & (Program)>
    {
        for (const statement of program.statements)
        {
            augmentResults(context, this.ownership(statement, context, this));
        }

        return context;
    }
}

// ============================================================================
// Borrow Checker
// ============================================================================

/**
 * Enforces borrowing rules.
 * 
 * Rules enforced:
 * 1. At any given time, you can have either one mutable reference or any number of immutable references
 * 2. References must always be valid
 */
export class BorrowChecker<TType> implements SemanticAnalyzer<TType, ISemanticContext<TType, 'borrow-checker'>>
{
    public can_walk(node: LocatedASTNode, context: ISemanticContext<TType>): node is Located & (Program<Located & Statement>)
    {
        return context.currentPhase == 'borrow-checker' && 'statementKind' in node && node.statementKind === 'program';
    }

    public walk(node: LocatedASTNode, context: ISemanticContext<TType>): AnalysisResult
    {
        return this.analyzeProgram(node as Located & (Program<Located & Statement>), context);
    }

    readonly priority = 95; // Run with ownership

    private readonly borrowState = new Map<string, {
        immutableBorrows: number;
        mutableBorrow: boolean;
    }>();

    analyzeExpression(expression: Located & (ExpressionLite), context: ISemanticContext<TType>): AnalysisResult
    {
        // this.reset();
        this.borrowState.clear();
        this.checkBorrowRules(expression, context);
        return context;
    }

    analyzeStatement(statement: Located & (Statement), context: ISemanticContext<TType>): AnalysisResult
    {
        // this.reset();
        this.checkStatementBorrows(statement, context);
        return context;
    }

    analyzeProgram(program: Located & (Program<Located & Statement>), context: ISemanticContext<TType>): AnalysisResult
    {
        // this.reset();
        this.borrowState.clear();

        for (const statement of program.statements)
        {
            this.checkStatementBorrows(statement, context);
        }

        return context;
    }

    private checkStatementBorrows(statement: Located & (Statement), context: ISemanticContext<TType>): void
    {
        switch (statement.statementKind)
        {
            case 'block':
                {
                    const block = statement as Located & (BlockStatement<Located & Statement>);
                    for (const stmt of block.statements)
                    {
                        this.checkStatementBorrows(stmt, context);
                    }
                    // Clear borrows at end of block
                    this.borrowState.clear();
                    break;
                }
            case 'expression':
                this.checkBorrowRules((statement as Located & (ExpressionStatement<Located & ExpressionLite>)).expression, context);
                break;
        }
    }

    private checkBorrowRules(expression: Located & (ExpressionLite), context: ISemanticContext<TType>): void
    {
        // Check for reference creation
        if (expression.type === ExpressionType.UnaryExpression)
        {
            const unary = expression as Located & (UnaryExpression);
            if (unary.operator === '&' || unary.operator === '&mut')
            {
                this.handleBorrow(unary.operand as Located & (ExpressionLite), unary.operator === '&mut', context);
            }
        }
    }

    private handleBorrow(expression: Located & (ExpressionLite), mutable: boolean, context: ISemanticContext<TType>): void
    {
        if (expression.type === ExpressionType.ParameterExpression)
        {
            const varName = (expression as Located & (ParameterExpression<any>)).name;

            let state = this.borrowState.get(varName);
            if (!state)
            {
                state = { immutableBorrows: 0, mutableBorrow: false };
                this.borrowState.set(varName, state);
            }

            if (mutable)
            {
                // Trying to create mutable borrow
                if (state.mutableBorrow)
                {
                    context.reportRecoverableErrorWithCode(
                        'E0499',
                        `Cannot borrow \`${varName}\` as mutable more than once at a time`,
                        expression.loc
                    );
                } else if (state.immutableBorrows > 0)
                {
                    context.reportRecoverableErrorWithCode(
                        'E0502',
                        `Cannot borrow \`${varName}\` as mutable because it is also borrowed as immutable`,
                        expression.loc
                    );
                } else
                {
                    state.mutableBorrow = true;
                }
            } else if (state.mutableBorrow)
            {
                // Trying to create immutable borrow
                context.reportRecoverableErrorWithCode(
                    'E0502',
                    `Cannot borrow \`${varName}\` as immutable because it is also borrowed as mutable`,
                    expression.loc
                );
            } else
            {
                state.immutableBorrows++;
            }
        }
    }
}

// // ============================================================================
// // Export built-in analyzers
// // ============================================================================

// export const BuiltinSemanticAnalyzers: SemanticAnalyzer<LLVMIRType>[] = [
//     new TypeInferenceAnalyzer(),
//     new OwnershipAnalyzer(),
//     new LifetimeAnalyzer(),
//     new BorrowChecker()
// ];
