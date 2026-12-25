import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { BlockStatement, TryStatement } from '../../../../parser/statements/index.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { i1Type, i32Type, llvmVoidType, type LLVMIRBasicBlock, type LLVMIRCall, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { emitCall } from '../parser/array-emit.js';
import { slotType, fromSlot } from '../slots.js';
import { ensureFunctionDeclared } from './vtable.js';
import { bytePointer } from './closure.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import { isBytePointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

/** `ExceptionRuntime.<name>(args)` (the runtime lives in ecmascript-base/exceptions.tsn) */
export function callExceptionRuntime(context: LLVMCodeGenContext, name: 'push' | 'pop' | 'raise' | 'current', args: LLVMIRValue[], handler?: LLVMIRCall['handler']): LLVMIRValue | undefined
{
    const fn = ensureFunctionDeclared(context, `ExceptionRuntime.${name}`);
    const type = fn?.returnType ?? (name === 'current' ? bytePointer : llvmVoidType);
    const result = type.kind === 'void' ? undefined : context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call', ...(result ? { result } : {}),
        func: { kind: 'var', name: `ExceptionRuntime.${name}`, type: { kind: 'function', returnType: type, parameters: fn?.parameters ?? args.map((arg, i) => ({ name: `arg${i}`, type: arg.type })) } },
        args, type, ...(handler ? { handler } : {}),
    });
    return result ? { kind: 'ssa', name: result, type } : undefined;
}

/** `throw value`: store it as the current exception and jump to the innermost handler */
export function emitThrow(context: LLVMCodeGenContext, value: LLVMIRValue): void
{
    const slot = isBytePointer(value.type) ? { ...value, type: slotType } : (() =>
    {
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result, value, toType: slotType });
        return { kind: 'ssa' as const, name: result, type: slotType };
    })();
    callExceptionRuntime(context, 'raise', [slot]);
}

/**
 * Leaves the `try` blocks from the innermost down to index `downTo` of the try stack (by `return`, `break` or `continue`): each
 * one removes its exception handler and runs its `finally` block inline. The stack is cut while a `finally` is emitted (a `return`
 * inside it only leaves the blocks outside it) and restored afterwards.
 */
export function leaveTries(context: LLVMCodeGenContext, walker: LLVMEmitPlugin, downTo: number): CompilerResult | undefined
{
    const saved = [...context.tryStack];
    try
    {
        for (let index = saved.length - 1; index >= downTo; index--)
        {
            const entry = saved[index]!;
            if (entry.hasHandler)
                leaveHandler(context);
            if (!entry.finallyBody)
                continue;
            context.tryStack.length = index;
            const block = context.currentBlock!;
            const node = entry.finallyBody as BlockStatement;
            context.freshScopeBlocks++;
            let result: CompilerResult;
            try
            {
                result = walker.emit(node as Located & BlockStatement, context, walker);
            }
            finally
            {
                context.freshScopeBlocks--;
            }
            if (!result.success)
                return result;
            const scopeBlock = context.getScopeBlock(node as unknown as LocatedASTNode);
            if (scopeBlock && scopeBlock !== block)
                block.instructions.push(...scopeBlock.instructions);
        }
        return undefined;
    }
    finally
    {
        context.tryStack.length = 0;
        context.tryStack.push(...saved);
    }
}

/**
 * Registers an exception handler and `setjmp`s its buffer inline (the jump must land in this very frame): the code goes on at
 * `protectedLabel`, which is opened, and a `throw` in there comes back at `thrownLabel`.
 */
function enterHandler(context: LLVMCodeGenContext, protectedLabel: string, thrownLabel: string): void
{
    const instructions = context.currentBlock!.instructions;
    const buffer = emitCall(context, 'calloc', bytePointer, [{ kind: 'const-int', value: 1, type: i32Type }, { kind: 'const-int', value: 512, type: i32Type }]);
    callExceptionRuntime(context, 'push', [buffer], { enters: thrownLabel });
    if (!context.module.functions.some(func => func.name === 'setjmp'))
        context.module.functions.unshift({ kind: 'function', name: 'setjmp', returnType: i32Type, parameters: [{ name: 'env', type: bytePointer }], blocks: [], linkage: 'external', attributes: ['returns_twice'] });
    const jumped = context.nextSSA();
    instructions.push({ kind: 'call', result: jumped, func: { kind: 'var', name: 'setjmp', type: { kind: 'function', returnType: i32Type, parameters: [{ name: 'env', type: bytePointer }] } }, args: [buffer], type: i32Type });
    const direct = context.nextSSA();
    instructions.push(
        { kind: 'icmp', result: direct, type: i32Type, cond: 'eq', left: { kind: 'ssa', name: jumped, type: i32Type }, right: { kind: 'const-int', value: 0, type: i32Type } },
        { kind: 'condbr', condition: { kind: 'ssa', name: direct, type: i1Type }, thenLabel: protectedLabel, elseLabel: thrownLabel },
        { kind: 'label', text: protectedLabel });
}

/** ends the innermost handler */
function leaveHandler(context: LLVMCodeGenContext): void
{
    callExceptionRuntime(context, 'pop', [], 'leaves');
}

/** the index of the first try block entered inside the innermost loop: the ones `break` / `continue` leave */
export function firstTryOfLoop(context: LLVMCodeGenContext, depth = context.loopDepth): number
{
    const index = context.tryStack.findIndex(entry => entry.loopDepth >= depth);
    return index < 0 ? context.tryStack.length : index;
}

export class TryStatementEmitPlugin extends LLVMEmitPlugin<Located & TryStatement>
{
    can_emit(node: LocatedASTNode): node is Located & TryStatement
    {
        return 'statementKind' in node && node.statementKind === 'try';
    }

    emit(statement: Located & TryStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const parent = context.currentBlock!;
        const push = (...instructions: LLVMIRBasicBlock['instructions']): void => { parent.instructions.push(...instructions); };
        const ssa = (type: LLVMIRType): { name: string; value: LLVMIRValue } => { const name = context.nextSSA(); return { name, value: { kind: 'ssa', name, type } }; };
        const emitBlock = (node: BlockStatement | undefined, hasHandler: boolean, runsFinally: boolean = true): CompilerResult =>
        {
            if (!node)
                return context;
            context.tryStack.push({ hasHandler, ...(runsFinally && statement.finallyBody ? { finallyBody: statement.finallyBody } : {}), loopDepth: context.loopDepth });
            // (a `finally` block was already emitted by every early exit: it gets blocks of its own again)
            if (runsFinally === false)
                context.freshScopeBlocks++;
            let result: CompilerResult;
            try
            {
                result = walker.emit(node as Located & BlockStatement, context, walker);
            }
            finally
            {
                if (runsFinally === false)
                    context.freshScopeBlocks--;
            }
            context.tryStack.pop();
            const scopeBlock = context.getScopeBlock(node as unknown as LocatedASTNode);
            if (scopeBlock && scopeBlock !== parent)
                parent.instructions.push(...scopeBlock.instructions);
            return result;
        };
        const terminated = (): boolean => ['ret', 'br', 'unreachable'].includes(parent.instructions.at(-1)?.kind ?? '');

        const hasCatch = !!statement.catchBody;
        const tryLabel = context.nextLabel('try_body'), catchLabel = context.nextLabel('try_catch'), afterLabel = context.nextLabel('try_after');

        // without a `catch`, or when a `finally` has to run although the `catch` body throws: whether an exception goes on after the cleanup
        let pending: LLVMIRValue | undefined;
        if (!hasCatch || statement.finallyBody)
        {
            const slot = ssa({ kind: 'ptr', to: i1Type });
            push({ kind: 'alloca', result: slot.name, type: i1Type }, { kind: 'store', value: { kind: 'const-bool', value: false, type: i1Type }, ptr: slot.value });
            pending = slot.value;
        }
        const leavePending = (): void => push({ kind: 'store', value: { kind: 'const-bool', value: true, type: i1Type }, ptr: pending! }, { kind: 'br', label: afterLabel });
        enterHandler(context, tryLabel, catchLabel);

        // the protected code
        let result = emitBlock(statement.body, true);
        if (!result.success)
            return result;
        if (!terminated())
        {
            leaveHandler(context);
            push({ kind: 'br', label: afterLabel });
        }

        // the exception path (the raiser already removed the handler)
        push({ kind: 'label', text: catchLabel });
        if (hasCatch)
        {
            const catchThrewLabel = context.nextLabel('catch_threw');
            context.enterScope(statement);
            const scopeBlock = context.currentBlock!;
            try
            {
                if (statement.catchVariable)
                {
                    const thrown = callExceptionRuntime(context, 'current', [])!;
                    const variableType = (context.lookupVariable(statement.catchVariable)?.type as NativeType<LLVMIRType> | undefined)?.native ?? bytePointer;
                    const value = isBytePointer(variableType) ? thrown : fromSlot(context, thrown, variableType) ?? thrown;
                    context.registerVariable({
                        name: statement.catchVariable, type: { kind: 'native', native: variableType } as NativeType<LLVMIRType>,
                        mutable: true, isParameter: true, ssa: (value as { name: string }).name, exported: false,
                    } as never);
                }
                if (pending)
                    enterHandler(context, context.nextLabel('catch_body'), catchThrewLabel);
                context.tryStack.push({ hasHandler: !!pending, ...(statement.finallyBody ? { finallyBody: statement.finallyBody } : {}), loopDepth: context.loopDepth });
                result = walker.emit(statement.catchBody as Located & BlockStatement, context, walker);
                context.tryStack.pop();
                const bodyBlock = context.getScopeBlock(statement.catchBody as unknown as LocatedASTNode);
                if (bodyBlock && bodyBlock !== scopeBlock)
                    scopeBlock.instructions.push(...bodyBlock.instructions);
            }
            finally
            {
                context.exitScope(statement);
            }
            parent.instructions.push(...scopeBlock.instructions);
            // an enclosing `if (c) try {..} catch {..}` merges the scope block of its body again: it must be empty by then
            if (scopeBlock !== parent)
                scopeBlock.instructions.length = 0;
            if (!result.success)
                return result;
            if (!terminated())
            {
                if (pending)
                    leaveHandler(context);
                push({ kind: 'br', label: afterLabel });
            }
            if (pending)
            {
                push({ kind: 'label', text: catchThrewLabel });
                leavePending();
            }
        }
        else
            leavePending();

        push({ kind: 'label', text: afterLabel });
        if (statement.finallyBody)
        {
            result = emitBlock(statement.finallyBody, false, false);
            if (!result.success)
                return result;
        }
        // (a `finally` that always returns or jumps drops the exception)
        if (pending && !terminated())
        {
            // the exception goes on after the cleanup
            const wasThrown = ssa(i1Type);
            const rethrow = context.nextLabel('try_rethrow'), done = context.nextLabel('try_done');
            push({ kind: 'load', result: wasThrown.name, type: i1Type, ptr: pending }, { kind: 'condbr', condition: wasThrown.value, thenLabel: rethrow, elseLabel: done }, { kind: 'label', text: rethrow });
            const thrown = callExceptionRuntime(context, 'current', [])!;
            callExceptionRuntime(context, 'raise', [thrown]);
            push({ kind: 'br', label: done }, { kind: 'label', text: done });
        }
        return context;
    }
}
