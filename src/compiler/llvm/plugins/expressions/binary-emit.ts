import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { BinaryExpression } from '../../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Operator } from '../../../semantic/plugins/type-inference/_types.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { binaryOperands, type BinaryOperatorEmit } from '../../binary-operands.js';

export class BinaryExpressionEmitPlugin extends LLVMEmitPlugin<Located & BinaryExpression<any>>
{
    can_emit(node: LocatedASTNode, context: PipelineContext<any>): node is Located & BinaryExpression<any>
    {
        return context.currentPhase === 'emit' && 'type' in node && node.type === ExpressionType.BinaryExpression;
    }

    /** the operator's declaration generates the code: the overload the operand types select */
    emit(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
        const written = (expression as { overloads?: Operator<LLVMIRType, ExpressionLite>[] }).overloads;
        const overloads = written ?? semanticContext?.operators.getAllForSymbol(expression.operator) as Operator<LLVMIRType, ExpressionLite>[] | undefined ?? [];
        const hooks = new Set(overloads.map(candidate => candidate.emit).filter(hook => !!hook));
        // what the first declaration of the symbol generates (a node an operator or a lowering made has no overloads to choose from)
        let hook = hooks.values().next().value;
        // overloads that do not generate the same code (`RawPointer<T> + u32`): the one the operand types of a written expression select
        if (written && hooks.size > 1)
            hook = (semanticContext?.findOverloadOf?.(expression, written, [expression.left, expression.right]) as Operator<LLVMIRType, ExpressionLite> | undefined)?.emit ?? hook;
        if (!hook)
            return context.reportRecoverableError(`LLVM binary operator '${expression.operator}' is not supported`, expression.loc);
        return (hook as unknown as BinaryOperatorEmit)(context, binaryOperands(expression, context, walker), expression);
    }
}
