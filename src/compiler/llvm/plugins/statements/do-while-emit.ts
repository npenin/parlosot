import { nextInModule } from '../../../../pipeline/module-counters.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { DoWhileStatement } from '../../../../parser/statements/index.js';
import { emitTruthiness } from '../../truthiness.js';
import { isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';

/** `do body while (cond)`: the body runs first; `continue` jumps to the condition, `break` to the end */
export class DoWhileStatementEmitPlugin extends LLVMEmitPlugin<Located & DoWhileStatement>
{
    can_emit(node: LocatedASTNode): node is Located & DoWhileStatement
    {
        return 'statementKind' in node && node.statementKind === 'do-while';
    }

    emit(statement: DoWhileStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const block = context.currentBlock!;
        const id = nextInModule('do-while');
        const bodyLabel = `dowhile.body.${id}`, condLabel = `dowhile.cond.${id}`, endLabel = `dowhile.end.${id}`;

        block.instructions.push({ kind: 'br', label: bodyLabel }, { kind: 'label', text: bodyLabel });
        context.pushLoopLabels(endLabel, condLabel, (statement as { label?: string }).label);
        const bodyResult = walker.emit(statement.body, context, walker);
        context.popLoopLabels();
        if (!bodyResult.success)
            return bodyResult;
        const bodyScopeBlock = context.getScopeBlock(statement.body);
        if (bodyScopeBlock && bodyScopeBlock !== block)
            block.instructions.push(...bodyScopeBlock.instructions);
        const last = block.instructions.at(-1);
        if (last?.kind !== 'ret' && last?.kind !== 'br' && last?.kind !== 'condbr')
            block.instructions.push({ kind: 'br', label: condLabel });
        block.instructions.push({ kind: 'label', text: condLabel });

        const condValue = walker.emit(statement.condition, context, walker);
        if (!condValue?.success)
            return context.reportRecoverableError('Failed to emit do-while condition');
        if (!isValue(condValue.output))
            return context.reportRecoverableError('do-while condition did not produce a value');
        const truth = emitTruthiness(condValue.output, context);
        if (!truth)
            return context.reportRecoverableError('do-while condition cannot be converted to a boolean');
        block.instructions.push({ kind: 'condbr', condition: truth, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: endLabel });
        return context;
    }
}
