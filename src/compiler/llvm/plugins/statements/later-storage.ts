/**
 * The storage of variables that a closure captures before their declaration (`const a = () => b(); const b = ..`): made at the start of
 * their statement list, each time it runs, so the closure and the declaration share it. The closure asks whether the declaration has run,
 * unless nothing can call it before that.
 */
import type { LLVMIRInstruction, LLVMIRType, LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { i1Type } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located } from '../../../../shared/extensions.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import type { VariableDeclaration } from '../../../../parser/statements/index.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import { earlyUseFunction } from '../../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { EarlyReach } from '../../early-reach.js';
import { emitECMAScriptStringLiteral } from '../parser/string-emit.js';
import { declareRuntimeFunction } from '../runtime-declare.js';
import { bytePointer, capturedByLambdas } from './closure.js';
import { variableLLVMType } from './variable-declaration-emit.js';

/** a variable as the backend knows it, where its storage came before its declaration */
export interface LaterVariable
{
    /** its storage exists: the declaration fills it */
    forward?: boolean;
    declared?: boolean;
    /** its storage says whether the declaration has run, and a closure made before that asks */
    asked?: boolean;
    /** in a closure: every read asks */
    early?: boolean;
    /** a top-level variable that may be read before its declaration has run: the global that says whether it has */
    declaredFlag?: string;
}

type Declaration = VariableDeclaration<LLVMIRType> & { forwardReferenced?: boolean };

const flagType: LLVMIRType = { kind: 'i8' };
/** a captured variable has 16 bytes on the heap (codeGenContext.ts), its value at most the first 8 */
const flagOffset = 8;

/** makes the storage of what the closures of `statements`, about to be emitted in the current scope, use before its declaration */
export function declareLaterVariables(statements: readonly unknown[], context: LLVMCodeGenContext): void
{
    const captured: (Set<string> | undefined)[] = [];
    let reach: EarlyReach | undefined;
    statements.forEach((statement, index) =>
    {
        const declaration = statement as Declaration & { statementKind?: string };
        if (declaration.statementKind !== 'variable-declaration' || typeof declaration.name !== 'string' || context.isModuleLevel)
            return;
        const name = declaration.name;
        let user = -1;
        if (context.heapVariables?.has(name))
            for (let i = 0; i < index && user < 0; i++)
                if ((captured[i] ??= capturedByLambdas(statements[i])).has(name))
                    user = i;
        // (hoisted functions that call each other: see function-hoisting.ts)
        if (user < 0 && !declaration.forwardReferenced)
            return;
        const type = variableLLVMType(declaration, context);
        context.registerVariable({ name, type: { kind: 'native', native: type } as NativeType<LLVMIRType>, mutable: !!declaration.mutable, exported: false });
        const variable = context.lookupVariable(name) as LaterVariable;
        variable.forward = true;
        variable.asked = user >= 0 && fitsBeforeFlag(type) && (reach ??= new EarlyReach(statements)).mayRead(name, index);
    });
}

function fitsBeforeFlag(type: LLVMIRType): boolean
{
    return type.kind !== 'array' && type.kind !== 'struct';
}

/** whether a closure made now has to ask before it reads `variable` */
export function isReadEarly(variable: LaterVariable): boolean
{
    return !!variable.early || !!variable.asked && !variable.declared;
}

/** a flag for each of the top-level variables of `statements`, globals already registered, that a function may read too early */
export function flagEarlyGlobals(statements: readonly unknown[], declarations: ReadonlyMap<string, object>, context: LLVMCodeGenContext): void
{
    const reach = new EarlyReach(statements);
    const positions = new Map<unknown, number>();
    statements.forEach((statement, index) =>
    {
        const written = statement as { statementKind?: string; declaration?: unknown };
        positions.set(written.statementKind === 'export-declaration' && written.declaration ? written.declaration : statement, index);
    });
    for (const [name, declaration] of declarations)
    {
        const variable = context.lookupVariable(name) as (LaterVariable & { isGlobal?: boolean; ssa?: string }) | undefined;
        const index = positions.get(declaration);
        if (!variable?.isGlobal || index === undefined || !reach.mayRead(name, index))
            continue;
        variable.declaredFlag = `${variable.ssa ?? name}.declared`;
        context.module.globals.push({ kind: 'global', name: variable.declaredFlag, type: flagType, value: { kind: 'const-int', value: 0, type: flagType }, internal: true, linkage: 'internal' } as never);
    }
}

/** the declaration of the variable whose storage is `storage` has run */
export function markDeclared(context: LLVMCodeGenContext, storage: string, type: LLVMIRType): void
{
    const flag = flagOf(context, storage, type);
    context.currentBlock!.instructions.push(declaredStore(flag));
}

/** what sets the flag at `flag` */
export function declaredStore(flag: LLVMIRValue): LLVMIRInstruction
{
    return { kind: 'store', value: { kind: 'const-int', value: 1, type: flagType }, ptr: flag };
}

/** throws if the declaration of `name`, whose storage is `storage`, has not run */
export function emitEarlyCheck(context: LLVMCodeGenContext, name: string, storage: string, type: LLVMIRType): void
{
    emitCheck(context, name, () => flagOf(context, storage, type));
}

/** the same for a top-level variable: `flag` is the global that says so */
export function emitEarlyGlobalCheck(context: LLVMCodeGenContext, name: string, flag: string): void
{
    emitCheck(context, name, () => flagGlobal(flag));
}

/** the storage of `name`, for an assignment: refused, as a read, before the declaration has run */
export function assignedVariable(context: LLVMCodeGenContext, name: string, type: LLVMIRType): LLVMIRValue
{
    const variable = context.lookupVariable(name) as (LaterVariable & { ssa?: string }) | undefined;
    if (variable?.early)
        emitEarlyCheck(context, name, variable.ssa!, type);
    else if (variable?.declaredFlag)
        emitEarlyGlobalCheck(context, name, variable.declaredFlag);
    return context.variablePointer(name, type);
}

export function flagGlobal(name: string): LLVMIRValue
{
    return { kind: 'var', name, type: { kind: 'ptr', to: flagType } };
}

function emitCheck(context: LLVMCodeGenContext, name: string, flagPointer: () => LLVMIRValue): void
{
    const refuse = earlyUseFunction();
    const declaration = refuse ? declareRuntimeFunction(context, refuse) : undefined;
    if (!declaration)
        return;
    const instructions = context.currentBlock!.instructions;
    const pointer = flagPointer();
    const flag = context.nextSSA();
    instructions.push({ kind: 'load', result: flag, type: flagType, ptr: pointer });
    const declared = context.nextSSA();
    instructions.push({ kind: 'icmp', result: declared, type: flagType, cond: 'ne', left: { kind: 'ssa', name: flag, type: flagType }, right: { kind: 'const-int', value: 0, type: flagType } });
    const early = context.nextLabel('early_use'), ready = context.nextLabel('declared');
    instructions.push({ kind: 'condbr', condition: { kind: 'ssa', name: declared, type: i1Type }, thenLabel: ready, elseLabel: early }, { kind: 'label', text: early });
    const text = emitECMAScriptStringLiteral(new ConstantExpression(name) as Located & ConstantExpression<string>, context);
    instructions.push({
        kind: 'call',
        func: { kind: 'var', name: `@${refuse}`, type: { kind: 'function', returnType: { kind: 'void' }, parameters: [{ name: 'name', type: text.type }] } },
        args: [text],
        type: { kind: 'void' },
    } as never);
    instructions.push({ kind: 'unreachable' }, { kind: 'label', text: ready });
}

function flagOf(context: LLVMCodeGenContext, storage: string, type: LLVMIRType): LLVMIRValue
{
    const instructions = context.currentBlock!.instructions;
    const bytes = context.nextSSA();
    instructions.push({ kind: 'cast', op: 'bitcast', result: bytes, value: { kind: 'ssa', name: storage, type: { kind: 'ptr', to: type } }, toType: bytePointer });
    const pointer = context.nextSSA();
    instructions.push({ kind: 'gep', result: pointer, type: flagType, ptr: { kind: 'ssa', name: bytes, type: bytePointer }, indices: [{ kind: 'const-int', value: flagOffset, type: { kind: 'i32' } }] });
    return { kind: 'ssa', name: pointer, type: { kind: 'ptr', to: flagType } };
}
