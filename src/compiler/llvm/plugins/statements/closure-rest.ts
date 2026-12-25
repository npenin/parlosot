import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { i1Type, i32Type, type LLVMIRInstruction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { slotType } from '../slots.js';
import { emitArrayValues } from '../parser/array-emit.js';
import { valuePointer } from '../value-emit.js';
import { bytePointer } from './closure-types.js';
import { cast, closureArguments, closureSignature, ownSlots, slotName } from './closure-entry.js';

/**
 * A call that gives its arguments one by one to a closure whose last parameter may be a packed `...rest` array: only the flags of the
 * closure say so. The call tests that bit, and a function shared by all calls of as many arguments packs them (`packingCall`).
 */

/** bit of the closure flags: the last parameter is a `...rest`, which takes one array */
export const restFlag = 2;

/** the shape of a function that has a `...rest` parameter, for the flags of a closure made at each use (`unnamed`: `emitFunctionValue`) */
export function restShape(parameters: readonly { rest?: boolean | undefined }[]): { arity: number; rest: boolean; unnamed: boolean } | undefined
{
    return parameters.some(parameter => parameter.rest === true) ? { arity: parameters.length, rest: true, unnamed: true } : undefined;
}

const constant = (value: number): LLVMIRValue => ({ kind: 'const-int', value, type: i32Type });
const ssa = (name: string, type: LLVMIRType): LLVMIRValue => ({ kind: 'ssa', name, type });

/** calls the entry `fn` of a closure: a slot comes back */
export function callEntry(context: LLVMCodeGenContext, fn: LLVMIRValue, environment: LLVMIRValue, slots: LLVMIRValue[]): LLVMIRValue
{
    const passed = closureArguments(context, slots);
    // every entry returns a slot, whether this call wants it or not (on wasm the signature of an indirect call is checked)
    const callee = cast(context, 'bitcast', fn, { kind: 'ptr', to: { kind: 'function', returnType: slotType, parameters: closureSignature } });
    // (named also when unwanted: the call takes a register number)
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'call', result, func: callee as LLVMIRValue & { kind: 'ssa' }, args: [environment, ...passed], type: slotType });
    return ssa(result, slotType);
}

/**
 * `tsn_call_rest.<count>(fn, env, flags, a0, ...)`: calls a closure that has a rest parameter with `count` arguments. The number of its
 * parameters is in bits 16..23 of the flags: those before the last one are given as they are (`undefined` where the call gives fewer).
 */
function packingCall(context: LLVMCodeGenContext, count: number): { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }
{
    const given = indexesTo(count).map(i => ({ name: slotName(i), type: slotType }));
    const shared = {
        name: `tsn_call_rest.${slotName(count)}`, returnType: slotType,
        parameters: [{ name: 'fn', type: bytePointer }, { name: 'env', type: bytePointer }, { name: 'flags', type: i32Type }, ...given],
    };
    if (context.module.functions.some(func => func.name === shared.name))
        return shared;
    const instructions: LLVMIRInstruction[] = [];
    const block = { kind: 'block' as const, label: 'rest_entry', instructions };
    context.module.functions.push({ kind: 'function', ...shared, blocks: [block], linkage: 'linkonce_odr' });
    const outer = context.currentBlock;
    context.currentBlock = block;
    try
    {
        const shifted = context.nextSSA();
        instructions.push({ kind: 'binop', op: 'udiv', result: shifted, type: i32Type, left: ssa('flags', i32Type), right: constant(65536) });
        const arity = context.nextSSA();
        instructions.push({ kind: 'binop', op: 'and', result: arity, type: i32Type, left: ssa(shifted, i32Type), right: constant(255) });
        const most = Math.max(count, ownSlots);
        for (let fixed = 0; fixed <= most; fixed++)
        {
            const nextLabel = `rest_after.${slotName(fixed)}`;
            // (more parameters than any case here: the last one packs what is left, and the rest parameter reads as absent)
            if (fixed < most)
            {
                const matches = context.nextSSA();
                const label = `rest_pack.${slotName(fixed)}`;
                instructions.push({ kind: 'icmp', result: matches, type: i32Type, cond: 'eq', left: ssa(arity, i32Type), right: constant(fixed + 1) },
                    { kind: 'condbr', condition: ssa(matches, i1Type), thenLabel: label, elseLabel: nextLabel }, { kind: 'label', text: label });
            }
            const slots: LLVMIRValue[] = given.map(parameter => ssa(parameter.name, slotType));
            const packed = slots.slice(0, fixed);
            while (packed.length < fixed)
                packed.push({ kind: 'const-null', type: slotType });
            packed.push(cast(context, 'bitcast', emitArrayValues(context, slots.slice(fixed), valuePointer), slotType));
            instructions.push({ kind: 'ret', value: callEntry(context, ssa('fn', bytePointer), ssa('env', bytePointer), packed) });
            if (fixed < most)
                instructions.push({ kind: 'label', text: nextLabel });
        }
    }
    finally
    {
        context.currentBlock = outer;
    }
    return shared;
}

function indexesTo(count: number): number[]
{
    const indexes: number[] = [];
    for (let i = 0; i < count; i++)
        indexes.push(i);
    return indexes;
}

/** `callEntry` for arguments given one by one, whatever the closure takes: the first `given` of `slots`, the others stand for omitted ones */
export function callEntryOneByOne(context: LLVMCodeGenContext, fn: LLVMIRValue, environment: LLVMIRValue, flags: LLVMIRValue, slots: LLVMIRValue[], given: number): LLVMIRValue
{
    const shared = packingCall(context, given);
    const instructions = context.currentBlock!.instructions;
    const restBit = context.nextSSA();
    instructions.push({ kind: 'binop', op: 'and', result: restBit, type: i32Type, left: flags, right: constant(restFlag) });
    const isRest = context.nextSSA();
    instructions.push({ kind: 'icmp', result: isRest, type: i32Type, cond: 'ne', left: ssa(restBit, i32Type), right: constant(0) });
    const restLabel = context.nextLabel('call_rest'), plainLabel = context.nextLabel('call_plain'), endLabel = context.nextLabel('call_end');
    instructions.push({ kind: 'condbr', condition: ssa(isRest, i1Type), thenLabel: restLabel, elseLabel: plainLabel }, { kind: 'label', text: restLabel });
    const packed = context.nextSSA();
    instructions.push({
        kind: 'call', result: packed, func: { kind: 'var', name: shared.name, type: { kind: 'function', returnType: slotType, parameters: shared.parameters } },
        args: [fn, environment, flags, ...slots.slice(0, given)], type: slotType,
    });
    instructions.push({ kind: 'br', label: endLabel }, { kind: 'label', text: plainLabel });
    const plain = callEntry(context, fn, environment, slots);
    instructions.push({ kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
    const result = context.nextSSA();
    instructions.push({ kind: 'phi', result, type: slotType, incomings: [{ value: ssa(packed, slotType), label: restLabel }, { value: plain, label: plainLabel }] });
    return ssa(result, slotType);
}
