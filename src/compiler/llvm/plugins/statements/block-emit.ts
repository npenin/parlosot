import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { BlockStatement, Statement, VariableDeclaration } from '../../../../parser/statements/index.js';
import type { LLVMIRBasicBlock, LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { variableLLVMType } from './variable-declaration-emit.js';
import { dropEntry, emitDrops, type DropEntry } from '../ownership/drops.js';

export class BraceBlockStatementEmitPlugin
    extends LLVMEmitPlugin<Located & BlockStatement<Located & Statement>>
{
    can_emit(expression: LocatedASTNode): expression is Located & BlockStatement<Located & Statement>
    {
        return 'statementKind' in expression && expression.statementKind === 'block';
    }

    emit(statement: Located & BlockStatement<Located & Statement>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult<LLVMIRBasicBlock>
    {
        const enclosing = context.currentBlock;
        context.enterScope(statement);
        const block = context.currentBlock!;
        const drops: DropEntry[] = [];
        context.dropScopes.push(drops);
        try
        {
            // (hoisted functions that call each other: see function-hoisting.ts)
            for (const stmt of statement.statements)
                if ((stmt as { forwardReferenced?: boolean }).forwardReferenced)
                    declareForward(stmt as unknown as VariableDeclaration<LLVMIRType>, context);
            for (const stmt of statement.statements)
            {
                augmentResults(context, walker?.emit(stmt, context, walker));
                // live from here on: an earlier `return` must not release it
                const owned = dropEntry(stmt);
                if (owned)
                    drops.push(owned);
            }
            const last = context.currentBlock!.instructions.at(-1)?.kind;
            if (drops.length && last !== 'ret' && last !== 'br' && last !== 'unreachable')
                emitDrops(context, walker, context.dropScopes.length - 1, statement.loc);
        }
        finally
        {
            context.dropScopes.pop();
            // an exception inside must not be hidden by a scope mismatch
            context.exitScope(statement);
            // The block has its own scope block: move its code where the statement appears. Emptied, so that a
            // parent merging its body's scope block (`if`, loops, `try`) finds nothing to duplicate.
            // A function body is already in the enclosing block (its scope was entered by the function).
            if (enclosing && enclosing !== block)
            {
                for (const instruction of block.instructions)
                    enclosing.instructions.push(instruction);
                block.instructions.length = 0;
            }
        }
        return context.pass(block);
    }
}

/** the storage of a binding a closure made before its declaration captures; the declaration fills it */
function declareForward(declaration: VariableDeclaration<LLVMIRType>, context: LLVMCodeGenContext): void
{
    const name = declaration.name as string;
    const type = { kind: 'native', native: variableLLVMType(declaration, context) } as NativeType<LLVMIRType>;
    context.registerVariable({ name, type, mutable: false, exported: false });
    (context.lookupVariable(name) as { forward?: boolean }).forward = true;
}
