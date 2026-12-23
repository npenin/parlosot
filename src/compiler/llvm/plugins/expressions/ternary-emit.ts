/**
 * Ternary Operator Emit Plugin
 * Handles: condition ? trueValue : falseValue
 * Emits LLVM select instruction
 */

import { valueOrUndefined } from '../../void-value.js';
import { emitTruthiness } from '../../truthiness.js';
import { type CompilerResult, LLVMEmitPlugin, type LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { getSemanticType } from '../type-inference/inferred-type.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { TernaryExpression } from '../../../../parser/expressions/ternary-expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { i1Type, isValue, type LLVMIRICmp, type LLVMIRSelect, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { convertArgument } from '../erasure.js';
import { boxingEnabled, isValuePointer, callValueFunction } from '../value-emit.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import { irKind, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

const pureOperators = new Set(['+', '-', '*', '<', '>', '<=', '>=', '==', '!=', '===', '!==']);

/** a constant, a variable read, or plain arithmetic over those: evaluating it early is harmless */
function isSimple(node: ExpressionLite): boolean
{
    const candidate = node as { type?: ExpressionType; operator?: string; left?: ExpressionLite; right?: ExpressionLite; operand?: ExpressionLite };
    switch (candidate.type)
    {
        case ExpressionType.ConstantExpression:
        case ExpressionType.ParameterExpression:
            return true;
        case ExpressionType.BinaryExpression:
            return pureOperators.has(candidate.operator ?? '') && !!candidate.left && !!candidate.right && isSimple(candidate.left) && isSimple(candidate.right);
        default:
            return false;
    }
}

/** whether the operand is declared `u8` with no `undefined` in its type (an element of a `Uint8Array`) */
function isPlainByte(context: LLVMCodeGenContext, node: ExpressionLite): boolean
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    const semantic = typeContext ? getSemanticType(typeContext, node as unknown as LocatedASTNode) : undefined;
    return semantic?.kind === 'native' && (semantic.native as { kind: string }).kind === 'u8';
}

export class TernaryEmitPlugin extends LLVMEmitPlugin<Located & TernaryExpression<any>>
{

    can_emit(expression: ExpressionLite | Statement | Type<any>): expression is TernaryExpression<any>
    {
        return 'type' in expression
            && expression.type === ExpressionType.TernaryExpression;
    }

    emit(expression: TernaryExpression<any>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const condition = walker.emit(expression.first, context, walker);
        if (!condition.success)
            return condition;
        if (!isValue(condition.output))
            return context.reportRecoverableError('Ternary condition did not produce an LLVM value', expression.first.loc);

        const isNullishCoalescing = expression.first === expression.second;
        let conditionValue = condition.output;
        let trueValue: LLVMIRValue;

        if (isNullishCoalescing)
        {
            trueValue = condition.output;
            // numbered after any call emitted first: LLVM wants registers in order
            let present = '';
            const operandType = condition.output.type;
            if (boxingEnabled(context) && isValuePointer(operandType))
            {
                // an `any` box: only `null` and `undefined` are absent
                const nullish = callValueFunction(context, 'isNullish', [condition.output], i1Type);
                present = context.nextSSA();
                context.currentBlock!.instructions.push({ kind: 'icmp', result: present, type: i1Type, cond: 'eq', left: nullish, right: { kind: 'const-int', value: 0, type: i1Type } });
            }
            else if ((present = context.nextSSA()) && (operandType.kind === 'double' || operandType.kind === 'float'))
                // `undefined` for a number is NaN: present = ordered
                context.currentBlock!.instructions.push({ kind: 'fcmp', result: present, type: operandType, cond: 'ord', left: condition.output, right: condition.output });
            else if (isPlainByte(context, expression.first))
                // a byte read has no spare value for `undefined`: 255 is a byte like the others
                context.currentBlock!.instructions.push({ kind: 'icmp', result: present, type: operandType, cond: 'eq', left: condition.output, right: condition.output });
            else if (operandType.kind === 'i1')
                // a boolean has no value of its own for `undefined` (it reads as false): `-1` would be `true`
                context.currentBlock!.instructions.push({ kind: 'icmp', result: present, type: operandType, cond: 'eq', left: condition.output, right: condition.output });
            else
            {
                const missingValue: LLVMIRValue = isPointer(operandType)
                    ? { kind: 'const-null', type: operandType }
                    : { kind: 'const-int', value: -1, type: operandType };
                const presentCheck: LLVMIRICmp = { kind: 'icmp', result: present, type: operandType, cond: 'ne', left: condition.output, right: missingValue };
                context.currentBlock!.instructions.push(presentCheck);
            }
            conditionValue = { kind: 'ssa', name: present, type: i1Type };
            // `a ?? b()`: the right side runs only when the left one is absent
            if (!isSimple(expression.third))
            {
                const lazy = this.emitLazy(expression, conditionValue, context, walker, condition.output);
                if (lazy)
                    return lazy;
            }
        } else
        {
            // any value is a condition (JS truthiness)
            const truthy = emitTruthiness(condition.output, context);
            if (!truthy)
                return context.reportRecoverableError('Ternary condition must have boolean type', expression.first.loc);
            conditionValue = truthy;

            // a branch that does work (a call, a member read on a value the condition guards) only runs when chosen
            if (!isSimple(expression.second) || !isSimple(expression.third))
            {
                const lazy = this.emitLazy(expression, truthy, context, walker);
                if (lazy)
                    return lazy;
            }

            const emittedTrueValue = walker.emit(expression.second, context, walker);
            if (!emittedTrueValue.success)
                return emittedTrueValue;
            if (!isValue(emittedTrueValue.output))
                return context.reportRecoverableError('Ternary true branch did not produce an LLVM value', expression.second.loc);
            trueValue = emittedTrueValue.output;
        }

        const falseValue = walker.emit(expression.third, context, walker);
        if (!falseValue.success)
            return falseValue;
        if (!isValue(falseValue.output))
            return context.reportRecoverableError('Ternary false branch did not produce an LLVM value', expression.third.loc);

        let resultType = context.getType(expression);
        if (!resultType)
            return context.reportRecoverableError('Unable to determine type of ternary expression');

        // Branches of different numeric types (e.g. `0 - x` with a double `x`) share the floating-point one.
        const isFloat = (t: { kind: string }): boolean => t.kind === 'float' || t.kind === 'double';
        const floatBranch = [trueValue, falseValue.output].find(v => isFloat(v.type));
        // (not over a boxed result, which also says `undefined`)
        if (floatBranch && !isFloat(resultType) && !(boxingEnabled(context) && isValuePointer(resultType)))
            resultType = floatBranch.type;
        // a result typed `any` / `unknown` is a tagged box: a concrete branch is boxed (same LLVM kind, a pointer, is not enough)
        const asResult = (value: LLVMIRValue): LLVMIRValue => boxingEnabled(context) && isValuePointer(resultType) && !isValuePointer(value.type)
            ? convertArgument(context, value, resultType!)
            : irKind(value.type) !== irKind(resultType!) ? coerceNumeric(value, resultType!, context) ?? value : value;
        trueValue = asResult(trueValue);
        const falseOutput = asResult(falseValue.output);

        const ssa = context.nextSSA();
        const selectInstruction: LLVMIRSelect = {
            kind: 'select',
            result: ssa,
            condition: conditionValue,
            trueValue,
            falseValue: falseOutput,
            type: resultType,
        };
        context.currentBlock!.instructions.push(selectInstruction);

        return context.pass({ kind: 'ssa', name: ssa, type: resultType });
    }

    /**
     * `c ? a : b` with real branches: only the chosen one is evaluated; the result goes through a stack slot.
     * `present` is the left side of `a ?? b`, emitted already: it is the first branch and is not emitted again.
     */
    private emitLazy(expression: TernaryExpression<any>, condition: LLVMIRValue, context: LLVMCodeGenContext, walker: LLVMEmitPlugin, present?: LLVMIRValue): CompilerResult | undefined
    {
        const resultType = context.getType(expression);
        if (!resultType)
            return undefined;
        const instructions = () => context.currentBlock!.instructions;
        // `done ? stop() : step()` with nothing to give: only the chosen branch runs, no value to keep
        if (resultType.kind === 'void')
        {
            const then = context.nextLabel('tern_then'), other = context.nextLabel('tern_else'), end = context.nextLabel('tern_end');
            instructions().push({ kind: 'condbr', condition, thenLabel: then, elseLabel: other }, { kind: 'label', text: then });
            const first = present ? context.pass(present) : walker.emit(expression.second, context, walker);
            if (!first.success)
                return first;
            instructions().push({ kind: 'br', label: end }, { kind: 'label', text: other });
            const second = walker.emit(expression.third, context, walker);
            if (!second.success)
                return second;
            instructions().push({ kind: 'br', label: end }, { kind: 'label', text: end });
            return second;
        }
        const slot = context.nextSSA();
        instructions().push({ kind: 'alloca', result: slot, type: resultType });
        const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: resultType } };
        const thenLabel = context.nextLabel('tern_then'), elseLabel = context.nextLabel('tern_else'), endLabel = context.nextLabel('tern_end');
        instructions().push({ kind: 'condbr', condition, thenLabel, elseLabel }, { kind: 'label', text: thenLabel });
        const branches = [expression.second, expression.third];
        const nextLabels = [elseLabel, endLabel];
        for (let branchIndex = 0; branchIndex < branches.length; branchIndex++)
        {
            const branch = branches[branchIndex]!;
            const label = nextLabels[branchIndex]!;
            const emitted = branchIndex === 0 && present ? context.pass(present) : valueOrUndefined(walker.emit(branch, context, walker), branch, context);
            if (!emitted.success)
                return emitted;
            if (!isValue(emitted.output))
                return context.reportRecoverableError('Ternary branch did not produce an LLVM value', branch.loc);
            // a branch of a ternary typed `unknown` / `any` (a tagged box) that is a concrete value: box it
            const value = boxingEnabled(context) && isValuePointer(resultType) && !isValuePointer(emitted.output.type)
                ? convertArgument(context, emitted.output, resultType)
                : irKind(emitted.output.type) !== irKind(resultType) ? coerceNumeric(emitted.output, resultType, context) ?? emitted.output : emitted.output;
            instructions().push({ kind: 'store', value, ptr: slotValue }, { kind: 'br', label: endLabel });
            if (label === elseLabel)
                instructions().push({ kind: 'label', text: elseLabel });
        }
        instructions().push({ kind: 'label', text: endLabel });
        const result = context.nextSSA();
        instructions().push({ kind: 'load', result, type: resultType, ptr: slotValue });
        return context.pass({ kind: 'ssa', name: result, type: resultType });
    }
}
