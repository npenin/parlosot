import { nextInModule } from '../../../../pipeline/module-counters.js';
import type { ForOfStatement } from '../../../../parser/statements/index.js';
import type { Located } from '../../../../shared/extensions.js';
import { i1Type, i8Type, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { CompilerResult, LLVMEmitPlugin } from '../../emit-plugin.js';
import { callBoxRuntime, valuePointer } from '../value-emit.js';

/** `for (x of value)` where only the value knows what it is: the runtime walks it (any-iteration.tsn). `continue` goes on with the next element. */
export function emitForOfAny(statement: Located & ForOfStatement, iterable: LLVMIRValue, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
{
    const parentBlock = context.currentBlock!;
    const name = statement.variable as string;
    context.enterScope(statement);
    try
    {
        const block = context.currentBlock!;
        const id = nextInModule('for');
        const condLabel = `for.of.cond.${id}`, bodyLabel = `for.of.body.${id}`, endLabel = `for.of.end.${id}`;
        context.registerVariable({ name, type: { kind: 'native', native: valuePointer }, mutable: true, exported: false });
        const variableSlot: LLVMIRValue = { kind: 'ssa', name: context.getVariableSSA(name)!, type: { kind: 'ptr', to: valuePointer } };

        const walk = callBoxRuntime(context, 'AnyIteration.begin', [iterable], pointerType);
        block.instructions.push({ kind: 'br', label: condLabel }, { kind: 'label', text: condLabel });
        const more = callBoxRuntime(context, 'AnyIteration.advance', [walk], i1Type);
        block.instructions.push({ kind: 'condbr', condition: more, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });
        block.instructions.push({ kind: 'store', value: callBoxRuntime(context, 'AnyIteration.element', [walk], valuePointer), ptr: variableSlot });

        context.pushLoopLabels(endLabel, condLabel, (statement as { label?: string }).label);
        const bodyResult = walker.emit(statement.body, context, walker);
        context.popLoopLabels();
        if (!bodyResult.success)
            return bodyResult;
        const bodyScopeBlock = context.getScopeBlock(statement.body);
        if (bodyScopeBlock && bodyScopeBlock !== block)
            block.instructions.push(...bodyScopeBlock.instructions);
        const last = block.instructions.at(-1)?.kind;
        if (last !== 'ret' && last !== 'br' && last !== 'condbr')
            block.instructions.push({ kind: 'br', label: condLabel });
        block.instructions.push({ kind: 'label', text: endLabel });
        return context;
    }
    finally
    {
        const loopBlock = context.getScopeBlock(statement);
        context.exitScope(statement);
        if (loopBlock && loopBlock !== parentBlock)
        {
            parentBlock.instructions.push(...loopBlock.instructions);
            loopBlock.instructions.length = 0;
        }
    }
}

const pointerType: LLVMIRType = { kind: 'ptr', to: i8Type };
