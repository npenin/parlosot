
import { LLVMTypeInferenceHeldReferenceWalkerPlugin } from './type-inference/held-reference.js';
import { collectPendingDeclarations } from '../../semantic/plugins/type-inference/_pending.js';
import { LLVMTypeInferenceTryStatementPlugin } from './type-inference/try.js';
import { LLVMTypeInferenceVariableDeclarationWalkerPlugin } from './type-inference/variable-declaration.js';
import { LLVMTypeInferenceFunctionDeclarationWalkerPlugin } from './type-inference/function-declaration.js';
import { LLVMTypeInferenceBlockStatementWalkerPlugin } from './type-inference/block.js';
import { LLVMTypeInferenceReturnStatementWalkerPlugin } from './type-inference/return-statement.js';
import { LLVMTypeInferenceCallExpressionWalkerPlugin } from './type-inference/call.js';
import { LLVMTypeInferenceBinaryExpressionWalkerPlugin } from './type-inference/binary.js';
import { LLVMTypeInferenceUnaryExpressionWalkerPlugin } from './type-inference/unary.js';
import { LLVMTypeInferenceTernaryExpressionWalkerPlugin } from './type-inference/ternary.js';
import { LLVMTypeInferenceAssignmentExpressionWalkerPlugin } from './type-inference/assignment.js';
import { LLVMTypeInferenceMemberExpressionWalkerPlugin } from './type-inference/member.js';
import { LLVMTypeInferenceConstantExpressionWalkerPlugin } from './type-inference/constant.js';
import { LLVMTypeInferenceClassDeclarationPlugin } from './type-inference/class.js';
import { LLVMTypeInferenceParameterExpressionWalkerPlugin } from './type-inference/parameter.js';
import { LLVMTypeInferenceLambdaExpressionWalkerPlugin } from './type-inference/lambda.js';
import { LLVMTypeInferenceNewExpressionWalkerPlugin } from './type-inference/new.js';
import { LLVMTypeInferenceInstantiateExpressionWalkerPlugin } from './type-inference/instantiate.js';
import { LLVMTypeInferenceForStatementWalkerPlugin } from './type-inference/for-statement.js';
import { i32Type, f32Type, f64Type, i64Type, type LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import { SemanticContext } from '../../../shared/SemanticContext.js';
import { PhaseHolder, type PipelineContext, type PipelineRunResult } from '../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../shared/extensions.js';
import type { ExpressionLite, IdentifierExpression } from '../../../parser/expressions/index.js';
import type { ExtensionLoader } from '../../../core/extension-loader/extension-loader.js';
import type { Program } from '../../../parser/statements/index.js';
import type { LLVMTypeInferenceContext } from '../index.js';
import { LLVMTypeInferenceImportStatementPlugin } from './type-inference/import.js';
import type { CompilationOptions } from '../../types.js';

// ============================================================================
// Type Inference Analyzer
// ============================================================================

/**
 * Infers types for expressions, especially function calls.
 * Assigns LLVM return types to call expressions when possible.
 * Persists inferred types using context.setType so codegen can query types.
 */
export class LLVMTypeInferenceAnalyzer
    extends PhaseHolder<LLVMIRType,
        'llvmInferType',
        LLVMTypeInferenceContext, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMTypeInferenceAnalyzer>
// implements SemanticAnalyzer<'inferType', LLVMIRType, LLVMTypeInferenceContext, LLVMTypeInferenceAnalyzer>
{
    constructor()
    {
        super('llvmInferType')
    }

    readonly phaseRoot = 'llvmInferType';

    createContext(context: PipelineContext<any>, loader: ExtensionLoader<LLVMIRType>, options: CompilationOptions<LLVMIRType>): LLVMTypeInferenceContext
    {
        return Object.assign(new SemanticContext<'llvmInferType', LLVMIRType>(this.phaseRoot, {
            currentScope: {
                variables: new Map(),
                types: new Map(),
                facts: []
            }, scopeStack: [], scopeMap: new Map()
        }, context.executedPhases), {
            functionReturnTypes: new Map<string, LLVMIRType>(),
            modules: options.compiledModules!,
            operators: options.operators!
        });
    }

    firstTimeInitialize(loader: ExtensionLoader<LLVMIRType>): void
    {
        super.firstTimeInitialize(loader);
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceVariableDeclarationWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceFunctionDeclarationWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceBlockStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceReturnStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceCallExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceBinaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceUnaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceTernaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceAssignmentExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceHeldReferenceWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceMemberExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceConstantExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceClassDeclarationPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceParameterExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceLambdaExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceNewExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceInstantiateExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceForStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceTryStatementPlugin());
        this.pluginOverrideRegistry.registerPlugin(new LLVMTypeInferenceImportStatementPlugin());
    }

    readonly priority = 10; // Run early, before ownership analysis

    can_llvmInferType(node: LocatedASTNode): node is Located & Program
    {
        return 'statementKind' in node && node.statementKind === 'program';
    }

    llvmInferType(node: LocatedASTNode, context: LLVMTypeInferenceContext, composer: any): PipelineRunResult<LocatedASTNode>
    {
        if ('statementKind' in node && node.statementKind === 'program')
        {
            return this.analyzeProgram(node as Located & Program, context);
        }
        return super.walk(node, context, composer);
    }

    // private errors: AnalysisError[] = [];
    // private warnings: AnalysisWarning[] = [];


    // private reset(): void
    // {
    //     this.errors = [];
    //     this.warnings = [];
    // }

    analyzeProgram(program: Located & Program, context: LLVMTypeInferenceContext): PipelineRunResult<LocatedASTNode>
    {
        // this.reset();

        const ctx = context as { scopeStack?: unknown[] };

        const enterScope = !ctx.scopeStack?.length;
        if (enterScope)
        {
            context.enterScope(program);
        }

        (context as { pendingTopLevel?: unknown }).pendingTopLevel = collectPendingDeclarations(program);
        const result = super.walk(program, context, this);

        if (enterScope)
            context.exitScope(program);

        return result;
    }

    public resolveNumericType(
        leftType?: LLVMIRType,
        rightType?: LLVMIRType
    ): LLVMIRType | undefined
    {
        const left = leftType?.kind;
        const right = rightType?.kind;
        const kinds: string[] = [];
        if (left)
            kinds.push(left as string);
        if (right)
            kinds.push(right as string);
        if (kinds.includes('double')) return f64Type;
        if (kinds.includes('float')) return f32Type;
        if (kinds.includes('i64')) return i64Type;
        if (kinds.includes('i32')) return i32Type;
        return undefined;
    }

    // protected isComparisonOperator(operator: string): boolean
    // {
    //     return ['==', '!=', '<', '<=', '>', '>='].includes(operator);
    // }

    // protected isLogicalOperator(operator: string): boolean
    // {
    //     return ['&&', '||'].includes(operator);
    // }

    public getFunctionName(method: unknown): string | undefined
    {
        if (typeof method === 'string')
        {
            return method;
        }

        if (method && typeof method === 'object')
        {
            if ('name' in method)
            {
                return (method as IdentifierExpression).name;
            }
            if ('value' in method)
            {
                return String((method).value);
            }
        }

        return undefined;
    }
}