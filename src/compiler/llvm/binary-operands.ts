import type { BinaryExpression } from '../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../parser/expressions/expression.js';
import { isValue, type LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from './codeGenContext.js';
import type { CompilerResult, LLVMEmitPlugin } from './emit-plugin.js';
import { valueOrUndefined } from './void-value.js';

/** the operands of a binary operator, for its `emit`: code is generated when one is asked for, and only then */
export interface BinaryOperands
{
    readonly walker: LLVMEmitPlugin;
    left(): CompilerResult;
    right(): CompilerResult;
}

/** the `emit` of an infix operator declaration */
export type BinaryOperatorEmit = (context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>) => CompilerResult;

export function binaryOperands(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): BinaryOperands
{
    const operand = (node: ExpressionLite, side: string) => (): CompilerResult =>
    {
        const result = valueOrUndefined(walker.emit(node, context, walker), node, context);
        if (!result.success || isValue(result.output))
            return result;
        return context.reportRecoverableError(`${side} operand of '${expression.operator}' did not produce a value`, expression.loc);
    };
    return { walker, left: operand(expression.left as ExpressionLite, 'Left'), right: operand(expression.right as ExpressionLite, 'Right') };
}

/** both operands, left first, for the operators that always evaluate both */
export function bothOperands(operands: BinaryOperands): { left: LLVMIRValue; right: LLVMIRValue } | { failure: CompilerResult }
{
    const left = operands.left();
    if (!left.success)
        return { failure: left };
    const right = operands.right();
    if (!right.success)
        return { failure: right };
    return { left: left.output as LLVMIRValue, right: right.output as LLVMIRValue };
}
