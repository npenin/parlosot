import { nextInModule } from '../../../../pipeline/module-counters.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

import type { IfStatement, Statement } from '../../../../parser/statements/index.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { emitTruthiness } from '../../truthiness.js';
import { isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { PipelineContext } from '../../../../pipeline/types.js';

export class IfStatementEmitPlugin extends LLVMEmitPlugin<Located & IfStatement>
{
    can_emit(expression: ExpressionLite | Statement, context: PipelineContext<any>): expression is IfStatement
    {
        return context.currentPhase == 'emit' && 'statementKind' in expression && expression.statementKind === 'if';
    }

    emit(statement: IfStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const block = context.currentBlock!;

        const labelId = nextInModule('if');

        const thenLabel = `then.${labelId}`;
        const elseLabel = `else.${labelId}`;
        const endLabel = `endif.${labelId}`;

        const condValue = walker.emit(statement.condition, context, walker);
        if (!condValue?.success)
            return augmentResults(context.reportRecoverableError('Failed to emit condition expression'), condValue);

        if (!isValue(condValue.output))
            return context.reportRecoverableError('Expected condition to be an SSA value');

        const condition = emitTruthiness(condValue.output, context);
        if (!condition)
            return context.reportRecoverableError('If condition cannot be converted to a boolean');

        // Use condbr and br instructions in LLVM IR AST
        block.instructions.push({
            kind: 'condbr',
            condition,
            thenLabel,
            elseLabel: statement.elseBranch ? elseLabel : endLabel
        });
        // Then branch
        block.instructions.push({ kind: 'label', text: thenLabel });
        const thenResult = walker.emit(statement.thenBranch, context, walker);
        if (!thenResult.success)
            return thenResult;
        const thenScopeBlock = context.getScopeBlock(statement.thenBranch);
        if (thenScopeBlock && thenScopeBlock !== block)
            block.instructions.push(...thenScopeBlock.instructions);
        const thenTerminator = block.instructions.at(-1);
        if (thenTerminator?.kind !== 'ret' && thenTerminator?.kind !== 'br' && thenTerminator?.kind !== 'condbr')
            block.instructions.push({ kind: 'br', label: endLabel });
        // Else branch
        if (statement.elseBranch)
        {
            block.instructions.push({ kind: 'label', text: elseLabel });
            const elseResult = walker.emit(statement.elseBranch, context, walker);
            if (!elseResult.success)
                return elseResult;
            const elseScopeBlock = context.getScopeBlock(statement.elseBranch);
            if (elseScopeBlock && elseScopeBlock !== block)
                block.instructions.push(...elseScopeBlock.instructions);
            const elseTerminator = block.instructions.at(-1);
            if (elseTerminator?.kind !== 'ret' && elseTerminator?.kind !== 'br' && elseTerminator?.kind !== 'condbr')
                block.instructions.push({ kind: 'br', label: endLabel });
        }
        block.instructions.push({ kind: 'label', text: endLabel });
        return context;
    }
}
