import type { LLVMOutput } from '../../emit-plugin.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { AsExpression } from '../../../../parser/plugins/as-operator-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { PhaseSupport, PipelineRunResult } from '../../../../pipeline/types.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { TypeExpression } from '../../../../parser/types.js';
import { isIterationNote } from '../../../semantic/plugins/type-inference/_written-iteration.js';
import { boxingEnabled, isValuePointer } from '../value-emit.js';
import { releaseHeld } from '../structural-emit.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import type { LLVMCodeGenerator } from '../../codeGenerator.js';
import { irKind, isBytePointer } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { cast, fromSlot, toSlot } from '../slots.js';

const isMachineValue = (type: LLVMIRType): boolean => ['double', 'float', 'i1', 'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64'].includes(type.kind);

export class AsOperatorEmitPlugin
    implements PhaseSupport<'emit', LLVMCodeGenContext, LocatedASTNode, Located & AsExpression<TypeExpression<Type<LLVMIRType>>>, LLVMOutput, LLVMOutput, Located & ExpressionLite, LLVMCodeGenerator>
{
    emit(node: Located & AsExpression<TypeExpression<Type<LLVMIRType>>>, context: LLVMCodeGenContext, walker: LLVMCodeGenerator): PipelineRunResult<LLVMOutput>
    {
        const result = walker.emit(node.left as LocatedASTNode, context, walker);
        if (!result.success || !result.output || !isValue(result.output))
            return result;

        const targetType = context.getType(node) ?? context.getType(node.left);
        if (!targetType || targetType.kind === 'opaque')
            return result;
        // a box and a slot are the same word: `value as JSValue` where `T` is an `any` (a generic native class cloned for `any` / a union) keeps `null` and numbers as they are
        if (boxingEnabled(context) && (isValuePointer(result.output.type) && targetType.kind === 'jsvalue' || result.output.type.kind === 'jsvalue' && isValuePointer(targetType)))
            return context.pass(cast(context, 'bitcast', result.output, targetType));
        // `x as string` on an `any` / `unknown`: unbox (both are pointers, so the kind check below would keep the box)
        if (boxingEnabled(context) && isValuePointer(targetType) !== isValuePointer(result.output.type))
        {
            const boxed = coerceNumeric(result.output, targetType, context);
            return boxed ? context.pass(boxed) : result;
        }
        // a number or a boolean going into a slot, or coming out of one (a generic native class cloned for `number`: `value as JSValue`, `slot as T`)
        if (targetType.kind === 'jsvalue' && isMachineValue(result.output.type))
            return context.pass(toSlot(context, result.output) ?? result.output);
        if (result.output.type.kind === 'jsvalue' && isMachineValue(targetType))
            return context.pass(fromSlot(context, result.output, targetType) ?? result.output);
        // `x as JSValue`, `x as ptr`: the same `i8*`, now meant as the other
        if (isBytePointer(result.output.type) && isBytePointer(targetType))
            return context.pass({ ...result.output, type: targetType });
        // `node as Map<..>` on a plain object type: what holds the collection there may be its wrapper (`Structural.hold`)
        const collection = releaseHeld(context, result.output, targetType);
        if (collection)
            return context.pass(collection);
        if (irKind(result.output.type) === irKind(targetType))
            return result;

        const converted = coerceNumeric(result.output, targetType, context);
        return converted ? context.pass(converted) : result;
    }

    can_walk(expression: LocatedASTNode): expression is Located & (AsExpression<LLVMIRType>)
    {
        return 'type' in expression
            && expression.type === ExpressionType.BinaryExpression
            && 'operator' in expression
            && expression.operator === 'as'
            // (one that says what a value is iterated as: iterated-value-emit.ts)
            && !isIterationNote(expression);
    }

    can_emit(expression: LocatedASTNode)
    {
        return this.can_walk(expression)
    }

}
