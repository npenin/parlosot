import { nextInModule } from '../../../../pipeline/module-counters.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { Expression } from '../../../../parser/expressions/expression.js';
import type { Parser } from '../../../../parser/parser.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { Statement, WhileStatement } from '../../../../parser/statements/index.js';
import { emitTruthiness } from '../../truthiness.js';
import { isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';

export class WhileStatementEmitPlugin extends LLVMEmitPlugin<Located & WhileStatement>
{
    can_emit(expression: LocatedASTNode): expression is Located & WhileStatement
    {
        return 'statementKind' in expression && expression.statementKind === 'while';
    }

    emit(statement: WhileStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const block = context.currentBlock!;

        const labelId = nextInModule('while');

        const condLabel = `while.cond.${labelId}`;
        const bodyLabel = `while.body.${labelId}`;
        const endLabel = `while.end.${labelId}`;

        block.instructions.push(
            { kind: 'br', label: condLabel },
            { kind: 'label', text: condLabel },
        );
        const condValue = walker.emit(statement.condition, context, walker);
        if (!condValue?.success)
            return context.reportRecoverableError('Failed to emit while condition expression');
        if (!isValue(condValue.output))
            return context.reportRecoverableError('While condition did not produce a valid value');

        const whileCondition = emitTruthiness(condValue.output, context);
        if (!whileCondition)
            return context.reportRecoverableError('While condition cannot be converted to a boolean');
        block.instructions.push({
            kind: 'condbr',
            condition: whileCondition,
            thenLabel: bodyLabel,
            elseLabel: endLabel
        });
        block.instructions.push({ kind: 'label', text: bodyLabel });
        context.pushLoopLabels(endLabel, condLabel, (statement as { label?: string }).label);
        const bodyResult = walker.emit(statement.body, context, walker);
        context.popLoopLabels();
        if (!bodyResult.success)
            return bodyResult;
        const bodyScopeBlock = context.getScopeBlock(statement.body);
        if (bodyScopeBlock && bodyScopeBlock !== block)
            block.instructions.push(...bodyScopeBlock.instructions);
        const bodyTerminator = block.instructions.at(-1);
        if (bodyTerminator?.kind !== 'ret' && bodyTerminator?.kind !== 'br' && bodyTerminator?.kind !== 'condbr')
            block.instructions.push({ kind: 'br', label: condLabel });
        block.instructions.push({ kind: 'label', text: endLabel });
        return context;
    }
}
