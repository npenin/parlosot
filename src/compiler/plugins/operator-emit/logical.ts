import { boxingEnabled, isValuePointer } from '../../llvm/plugins/value-emit.js';
import { getSemanticType } from '../../llvm/plugins/type-inference/inferred-type.js';
import { emitTruthiness } from '../../llvm/truthiness.js';
import { coerceNumeric } from '../../llvm/numeric-coerce.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import type { LLVMTypeInferenceContext } from '../../llvm/emit-plugin.js';
import { convertResult } from '../../llvm/plugins/erasure.js';
import { convertArgument } from '../../llvm/plugins/erasure.js';
import type { LocatedASTNode } from '../../../shared/extensions.js';
import { f64Type, i1Type, type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { type CompilerResult } from '../../llvm/emit-plugin.js';
import type { LLVMCodeGenContext } from '../../llvm/codeGenContext.js';
import { isPointer } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { BinaryOperands } from '../../llvm/binary-operands.js';

/** whether a value of type `value` is held as it is by a slot of type `slot` */
function isSameOperandType(value: LLVMIRType, slot: LLVMIRType): boolean
{
    if (value.kind !== slot.kind)
        return false;
    if (value.kind !== 'ptr' || slot.kind !== 'ptr')
        return true;
    return value.to.kind === 'struct' && slot.to.kind === 'struct' && value.to.name === slot.to.name;
}

function semanticTypeOf(node: ExpressionLite, context: LLVMCodeGenContext): Type<any> | undefined
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    return typeContext ? getSemanticType(typeContext, node as unknown as LocatedASTNode) : undefined;
}

/** `a && b` / `a || b` on any operands (JS truthiness); `b` is only evaluated when `a` does not decide */
/**
 * `a && b` is `b` when `a` is truthy, else `a` (`""`, `0`) if the result can hold it, else the absent value;
 * `a || b` is `a` when truthy, else `b`: the value lives in a slot of the result type
 */
function emitShortCircuitValue(isAnd: boolean, expression: BinaryExpression<ExpressionLite>, left: LLVMIRValue, leftTruth: LLVMIRValue, resultType: LLVMIRType, context: LLVMCodeGenContext, operands: BinaryOperands): CompilerResult
{
    const instructions = () => context.currentBlock!.instructions;
    const slot = context.nextSSA();
    instructions().push({ kind: 'alloca', result: slot, type: resultType });
    const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: resultType } };
    const absent: LLVMIRValue = isPointer(resultType) ? { kind: 'const-null', type: resultType } : resultType.kind === 'double' || resultType.kind === 'float' ? { kind: 'const-float', value: 0, type: resultType } : { kind: 'const-int', value: 0, type: resultType } as LLVMIRValue;
        // the `undefined` literal is the absent value of a pointer result. A number constant is not (`n || 7`): it goes
    // there as the double a `number` is, never as the pointer 7
    const constantBase = (node: ExpressionLite): string | undefined =>
    {
        const type = semanticTypeOf(node, context);
        const base = type?.kind === 'literal' ? type.parent as Type<any> : type;
        return base?.kind === 'primitive' ? base.name : undefined;
    };
    const toResult = (value: LLVMIRValue, node: ExpressionLite): LLVMIRValue =>
    {
        const name = constantBase(node);
        if (value.kind === 'const-int' && isPointer(resultType) && name !== 'number' && name !== 'boolean')
            return { kind: 'const-null', type: resultType };
        if ((name === 'number' || resultType.kind === 'double') && value.type.kind !== 'double' && value.type.kind !== 'i1' && !isPointer(value.type))
            value = coerceNumeric(value, f64Type, context) ?? value;
        return isValuePointer(resultType) && !isValuePointer(value.type) ? convertArgument(context, value, resultType) : convertResult(context, value, resultType);
    };
    // the operand kept as the result when the test decides. An `a` of another type (`flag && name`) has no
    // place in the slot of `b`'s type: the absent value stands for it. An `any` holds both, but not in the
    // runtime file that defines what an `any` is
    const keepsLeft = !isAnd || isValuePointer(resultType) && boxingEnabled(context) || isSameOperandType(left.type, resultType);
    instructions().push({ kind: 'store', value: keepsLeft ? toResult(left, expression.left) : absent, ptr: slotValue });
    const rightLabel = context.nextLabel('sc_right'), endLabel = context.nextLabel('sc_end');
    instructions().push(isAnd
        ? { kind: 'condbr', condition: leftTruth, thenLabel: rightLabel, elseLabel: endLabel }
        : { kind: 'condbr', condition: leftTruth, thenLabel: endLabel, elseLabel: rightLabel }, { kind: 'label', text: rightLabel });
    const right = operands.right();
    if (!right.success)
        return right;
    instructions().push({ kind: 'store', value: toResult((right.output as LLVMIRValue), expression.right), ptr: slotValue }, { kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
    const result = context.nextSSA();
    instructions().push({ kind: 'load', result, type: resultType, ptr: slotValue });
    return context.pass({ kind: 'ssa', name: result, type: resultType });
}

function emitShortCircuit(isAnd: boolean, expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, operands: BinaryOperands): CompilerResult
{
    const left = operands.left();
    if (!left.success)
        return left;
    const leftTruth = emitTruthiness((left.output as LLVMIRValue), context);
    if (!leftTruth)
        return context.reportRecoverableError(`Left operand of '${expression.operator}' cannot be used as a condition`, expression.loc);
    const instructions = () => context.currentBlock!.instructions;
    // `x && f(x)` / `x || y` on operands that are not booleans: the result is the value of one operand
    const resultType = context.getType(expression) as LLVMIRType | undefined;
    if (resultType && resultType.kind !== 'i1' && resultType.kind !== 'void' && resultType.kind !== 'opaque')
        return emitShortCircuitValue(isAnd, expression, left.output as LLVMIRValue, leftTruth, resultType, context, operands);
    const slot = context.nextSSA();
    instructions().push({ kind: 'alloca', result: slot, type: i1Type });
    const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: i1Type } };
    instructions().push({ kind: 'store', value: leftTruth, ptr: slotValue });
    const rightLabel = context.nextLabel('sc_right'), endLabel = context.nextLabel('sc_end');
    instructions().push(isAnd
        ? { kind: 'condbr', condition: leftTruth, thenLabel: rightLabel, elseLabel: endLabel }
        : { kind: 'condbr', condition: leftTruth, thenLabel: endLabel, elseLabel: rightLabel }, { kind: 'label', text: rightLabel });
    const right = operands.right();
    if (!right.success)
        return right;
    const rightTruth = emitTruthiness((right.output as LLVMIRValue), context);
    if (!rightTruth)
        return context.reportRecoverableError(`Right operand of '${expression.operator}' cannot be used as a condition`, expression.loc);
    instructions().push({ kind: 'store', value: rightTruth, ptr: slotValue }, { kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
    const result = context.nextSSA();
    instructions().push({ kind: 'load', result, type: i1Type, ptr: slotValue });
    return context.pass({ kind: 'ssa', name: result, type: i1Type });
}

/** `a && b`: `b` is only evaluated when `a` is truthy */
export function emitAnd(context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>): CompilerResult
{
    return emitShortCircuit(true, expression, context, operands);
}

/** `a || b`: `b` is only evaluated when `a` is falsy */
export function emitOr(context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>): CompilerResult
{
    return emitShortCircuit(false, expression, context, operands);
}
