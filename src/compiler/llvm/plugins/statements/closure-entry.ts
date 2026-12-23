import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { isPointer, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { isSlotType } from '../erasure.js';
import { fromSlot, slotType, toSlot } from '../slots.js';
import { bytePointer } from './closure-types.js';

export const cast = (context: LLVMCodeGenContext, op: 'bitcast', value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue =>
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op, result, value, toType });
    return { kind: 'ssa', name: result, type: toType };
};

/**
 * Every closure is called with the SAME convention, whatever its signature: parameters and result are pointer-sized slots
 * (generic `T` code cannot know the concrete types). A lifted function keeps its concrete signature; `name.__abi` is the entry
 * the closure object points to: it converts the slots to the concrete parameters, calls, and converts the result back.
 */
export function emitSlotEntry(context: LLVMCodeGenContext, concrete: { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }, asMethod = false): { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }
{
    const explicit = concrete.parameters.slice(1);
    // a method (`this` first): the entry takes the receiver where a closure takes its environment, and hands it on as `this`
    const abiName = `${concrete.name}.${asMethod ? '__mabi' : '__abi'}`;
    const abiParameters: { name: string; type: LLVMIRType }[] = [];
    for (let i = 0; i < explicit.length; i++)
        abiParameters.push({ name: slotName(i), type: slotType });
    // also when the function returns nothing: its caller may expect a value, and gets `undefined`
    const entryFunction = { name: abiName, returnType: slotType, parameters: [{ name: '__env', type: bytePointer }, ...abiParameters] };
    if (context.module.functions.some(func => func.name === abiName))
        return entryFunction;

    const block = { kind: 'block' as const, label: `${abiName}_entry`, instructions: [] as import('../../../../llvm-adapter/llvm-ir-ast.js').LLVMIRInstruction[] };
    context.module.functions.push({
        kind: 'function', ...entryFunction, blocks: [block],
        // (a lambda, or the thunk of a named function: every module that needs one has its own)
        ...(concrete.name.startsWith('lambda.') || concrete.name.endsWith('.__thunk') ? { linkage: 'internal' as const } : {}),
    });
    const outer = context.currentBlock;
    context.currentBlock = block;
    try
    {
        const environment: LLVMIRValue = { kind: 'ssa', name: '__env', type: bytePointer };
        const args: LLVMIRValue[] = [asMethod && concrete.parameters[0] && isPointer(concrete.parameters[0].type) && !isSlotType(concrete.parameters[0].type)
            ? cast(context, 'bitcast', environment, concrete.parameters[0].type)
            : environment];
        explicit.forEach((parameter, i) =>
        {
            const slot: LLVMIRValue = { kind: 'ssa', name: slotName(i), type: slotType };
            args.push(isSlotType(parameter.type) ? slot : fromSlot(context, slot, parameter.type) ?? slot);
        });
        const result = concrete.returnType.kind === 'void' ? undefined : context.nextSSA();
        block.instructions.push({
            kind: 'call', ...(result ? { result } : {}),
            func: { kind: 'var', name: concrete.name, type: { kind: 'function', returnType: concrete.returnType, parameters: concrete.parameters } },
            args, type: concrete.returnType,
        });
        if (!result)
            block.instructions.push({ kind: 'ret', value: { kind: 'const-null', type: slotType } });
        else
        {
            const value: LLVMIRValue = { kind: 'ssa', name: result, type: concrete.returnType };
            block.instructions.push({ kind: 'ret', value: isSlotType(concrete.returnType) ? value : toSlot(context, value) ?? value });
        }
    }
    finally
    {
        context.currentBlock = outer;
    }
    return entryFunction;
}

/** `a0`, `a1`, ...: the name of the i-th slot parameter of a closure entry (digits by hand: no number-to-string in this module) */
export function slotName(i: number): string
{
    const digits = '0123456789';
    if (i < 10)
        return 'a' + digits.charAt(i);
    return 'a' + digits.charAt(Math.floor(i / 10)) + digits.charAt(i % 10);
}
