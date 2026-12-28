import { declareLaterVariables } from './later-storage.js';
import { nextInModule } from '../../../../pipeline/module-counters.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

import type { Statement, SwitchStatement } from '../../../../parser/statements/index.js';
import { i32Type, isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { emitTruthiness } from '../../truthiness.js';
import { augmentResults } from '../../../../pipeline/runner.js';

export class SwitchStatementEmitPlugin extends LLVMEmitPlugin<Located & SwitchStatement>
{
    can_emit(expression: LocatedASTNode): expression is Located & SwitchStatement
    {
        return 'statementKind' in expression && expression.statementKind === 'switch';
    }

    /** non-integer subjects (strings): `if (p0) goto case0; else if (p1) goto case1; ... else goto default` */
    private emitConditionChain(statement: Located & SwitchStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin,
        caseLabels: string[], defaultLabel: string, endLabel: string): CompilerResult
    {
        const block = context.currentBlock!;
        for (let i = 0; i < statement.cases.length; i++)
        {
            const test = walker.emit(statement.cases[i]!.pattern as Located & ExpressionLite, context, walker);
            if (!test?.success || !isValue(test.output))
                return augmentResults(context.reportRecoverableError('Failed to emit switch case test'), test);
            const condition = emitTruthiness(test.output, context);
            if (!condition)
                return context.reportRecoverableError('Switch case test cannot be converted to a boolean');
            const nextLabel = `${caseLabels[i]}.next`;
            block.instructions.push({ kind: 'condbr', condition, thenLabel: caseLabels[i]!, elseLabel: nextLabel });
            block.instructions.push({ kind: 'label', text: nextLabel });
        }
        block.instructions.push({ kind: 'br', label: defaultLabel });
        return this.emitBodies(statement, context, walker, caseLabels, defaultLabel, endLabel);
    }

    emit(statement: Located & SwitchStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const block = context.currentBlock!;

        const labelId = nextInModule('switch');

        const endLabel = `switch.end.${labelId}`;
        const defaultLabel = statement.defaultCase
            ? `switch.default.${labelId}`
            : endLabel;

        const caseLabels = statement.cases.map((_, i) =>
            `switch.case.${labelId}.${i}`
        );

        if (statement.conditionCases)
            return this.emitConditionChain(statement, context, walker, caseLabels, defaultLabel, endLabel);

        const switchResult = walker.emit(statement.expression as Located & ExpressionLite, context, walker);
        if (!switchResult?.success || !switchResult.output)
        {
            return augmentResults(context.reportRecoverableError('Failed to emit switch expression'), switchResult);
        }
        if (!isValue(switchResult.output))
            return augmentResults(context.reportRecoverableError('Switch expression did not produce a value'), switchResult);
        const switchValue = switchResult.output;
        const switchType = context.getType(statement.expression) ?? i32Type;

        const cases: Array<{ value: typeof switchValue; label: string; }> = [];
        for (let i = 0; i < statement.cases.length; i++)
        {
            const patternResult = walker.emit(statement.cases[i]!.pattern as Located & ExpressionLite, context, walker);
            if (!patternResult?.success || !patternResult.output || !isValue(patternResult.output))
            {
                return augmentResults(context.reportRecoverableError('Failed to emit switch case pattern'), patternResult);
            }
            cases.push({ value: patternResult.output, label: caseLabels[i]! });
        }

        block.instructions.push({
            kind: 'switch',
            value: switchValue,
            type: switchType,
            defaultLabel,
            cases
        });

        return this.emitBodies(statement, context, walker, caseLabels, defaultLabel, endLabel);
    }

    private emitBodies(statement: Located & SwitchStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin,
        caseLabels: string[], defaultLabel: string, endLabel: string): CompilerResult
    {
        // `break` leaves the switch; `continue` still belongs to the enclosing loop
        context.pushLoopLabels(endLabel, context.currentLoopLabels?.continueLabel ?? endLabel, (statement as { label?: string }).label);
        try
        {
            return this.emitBodiesInner(statement, context, walker, caseLabels, defaultLabel, endLabel);
        }
        finally
        {
            context.popLoopLabels();
        }
    }

    private emitBodiesInner(statement: Located & SwitchStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin,
        caseLabels: string[], defaultLabel: string, endLabel: string): CompilerResult
    {
        const block = context.currentBlock!;
        for (let i = 0; i < statement.cases.length; i++)
        {
            block.instructions.push({ kind: 'label', text: caseLabels[i]! });
            declareLaterVariables(statement.cases[i]!.body, context);
            for (const stmt of statement.cases[i]!.body)
            {
                const bodyResult = walker.emit(stmt, context, walker);
                if (!bodyResult.success)
                    return bodyResult;
                // a `{ ... }` body emits into its own scope block: splice it in, as `if` does
                const scopeBlock = context.getScopeBlock(stmt);
                if (scopeBlock && scopeBlock !== block)
                    block.instructions.push(...scopeBlock.instructions);
            }
            if (!['ret', 'br', 'condbr'].includes(block.instructions.at(-1)?.kind ?? ''))
                // no `break`: on to the next case, as in JavaScript (the `=>` form ends here)
                block.instructions.push({ kind: 'br', label: statement.cases[i]!.arrow ? endLabel : caseLabels[i + 1] ?? defaultLabel });
        }

        if (statement.defaultCase)
        {
            block.instructions.push({ kind: 'label', text: defaultLabel });
            declareLaterVariables(statement.defaultCase, context);
            for (const stmt of statement.defaultCase)
            {
                const bodyResult = walker.emit(stmt, context, walker);
                if (!bodyResult.success)
                    return bodyResult;
                // a `{ ... }` body emits into its own scope block: splice it in, as `if` does
                const scopeBlock = context.getScopeBlock(stmt);
                if (scopeBlock && scopeBlock !== block)
                    block.instructions.push(...scopeBlock.instructions);
            }
            if (!['ret', 'br', 'condbr'].includes(block.instructions.at(-1)?.kind ?? ''))
                block.instructions.push({ kind: 'br', label: endLabel });
        }

        block.instructions.push({ kind: 'label', text: endLabel });
        return context
    }
}
