import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { i1Type, i32Type, i64Type, type LLVMIRInstruction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { slotType } from '../slots.js';
import { emitArrayInstance, emitCall, setArrayData } from '../parser/array-emit.js';
import { bytePointer } from './closure-types.js';
import { cast, closureArguments, closureSignature, ownSlots, slotName } from './closure-entry.js';

/**
 * A call that gives its arguments one by one to a closure whose last parameter may be a packed `...rest` array: only the flags of the
 * closure say so. The call tests that bit, and one function shared by all calls packs them (`packingCall`).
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

const nullSlot: LLVMIRValue = { kind: 'const-null', type: slotType };
const slotAddressType: LLVMIRType = { kind: 'ptr', to: slotType };

/** calls the entry `fn` of a closure with the arguments of `closureSignature`: a slot comes back */
function callWith(context: LLVMCodeGenContext, fn: LLVMIRValue, environment: LLVMIRValue, passed: LLVMIRValue[]): LLVMIRValue
{
    // every entry returns a slot, whether this call wants it or not (on wasm the signature of an indirect call is checked)
    const callee = cast(context, 'bitcast', fn, { kind: 'ptr', to: { kind: 'function', returnType: slotType, parameters: closureSignature } });
    // (named also when unwanted: the call takes a register number)
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'call', result, func: callee as LLVMIRValue & { kind: 'ssa' }, args: [environment, ...passed], type: slotType });
    return ssa(result, slotType);
}

/** `callWith` for arguments that are what the closure takes */
export function callEntry(context: LLVMCodeGenContext, fn: LLVMIRValue, environment: LLVMIRValue, slots: LLVMIRValue[]): LLVMIRValue
{
    return callWith(context, fn, environment, closureArguments(context, slots));
}

const packingCall = {
    name: 'tsn_call_rest', returnType: slotType,
    parameters: [{ name: 'fn', type: bytePointer }, { name: 'flags', type: i32Type }, { name: 'count', type: i32Type }, ...closureSignature],
};

/**
 * `tsn_call_rest(fn, flags, count, env, a0..a5, extra)`: calls a closure that has a rest parameter with `count` arguments, laid out as for
 * any closure (`closureSignature`). The number of its parameters is in bits 16..23 of the flags: the arguments before the last one stay
 * where they are, those from there on move to an array.
 */
function ensurePackingCall(context: LLVMCodeGenContext): void
{
    if (context.module.functions.some(func => func.name === packingCall.name))
        return;
    const instructions: LLVMIRInstruction[] = [];
    const block = { kind: 'block' as const, label: 'rest_entry', instructions };
    context.module.functions.push({ kind: 'function', ...packingCall, blocks: [block], linkage: 'linkonce_odr' });
    const integer = (op: 'add' | 'sub' | 'udiv' | 'and', left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue =>
    {
        const result = context.nextSSA();
        instructions.push({ kind: 'binop', op, result, type: i32Type, left, right });
        return ssa(result, i32Type);
    };
    const below = (left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue =>
    {
        const result = context.nextSSA();
        instructions.push({ kind: 'icmp', result, type: i32Type, cond: 'ult', left, right });
        return ssa(result, i1Type);
    };
    const choose = (condition: LLVMIRValue, trueValue: LLVMIRValue, falseValue: LLVMIRValue): LLVMIRValue =>
    {
        const result = context.nextSSA();
        instructions.push({ kind: 'select', result, condition, trueValue, falseValue, type: trueValue.type });
        return ssa(result, trueValue.type);
    };
    const address = (base: LLVMIRValue, index: LLVMIRValue): LLVMIRValue =>
    {
        const result = context.nextSSA();
        instructions.push({ kind: 'gep', result, type: slotType, ptr: base, indices: [index] });
        return ssa(result, slotAddressType);
    };
    const load = (ptr: LLVMIRValue, type: LLVMIRType): LLVMIRValue =>
    {
        const result = context.nextSSA();
        instructions.push({ kind: 'load', result, type, ptr });
        return ssa(result, type);
    };
    const slotsOf = (count: LLVMIRValue): LLVMIRValue => emitCall(context, 'calloc', bytePointer, [count, constant(8)]);
    const outer = context.currentBlock;
    context.currentBlock = block;
    try
    {
        const position = ssa('position', { kind: 'ptr', to: i32Type });
        instructions.push({ kind: 'alloca', result: 'position', type: i32Type }, { kind: 'store', value: constant(0), ptr: position });
        const count = ssa('count', i32Type), own = constant(ownSlots);
        const arity = integer('and', integer('udiv', ssa('flags', i32Type), constant(65536)), constant(255));
        const fixed = integer('sub', arity, constant(1));
        const packed = choose(below(fixed, count), integer('sub', count, fixed), constant(0));
        // the arguments as the callee takes them: its own six, then the table of the others (their number first)
        const passed = cast(context, 'bitcast', slotsOf(integer('add', arity, constant(ownSlots + 2))), slotAddressType);
        for (let i = 0; i < ownSlots; i++)
            instructions.push({ kind: 'store', value: ssa(slotName(i), slotType), ptr: address(passed, constant(i)) });
        const passedAt = (index: LLVMIRValue): LLVMIRValue => address(passed, choose(below(index, own), index, integer('add', index, constant(1))));
        const extra = cast(context, 'bitcast', ssa(closureSignature[closureSignature.length - 1]!.name, bytePointer), slotAddressType);
        const data = slotsOf(packed);
        const elements = cast(context, 'bitcast', data, slotAddressType);
        instructions.push({ kind: 'br', label: 'rest_next' }, { kind: 'label', text: 'rest_next' });
        const index = load(position, i32Type);
        instructions.push({ kind: 'condbr', condition: below(index, count), thenLabel: 'rest_move', elseLabel: 'rest_call' }, { kind: 'label', text: 'rest_move' });
        const from = choose(below(index, own), address(passed, index), address(extra, integer('sub', index, constant(ownSlots - 1))));
        const value = load(from, slotType);
        instructions.push({ kind: 'store', value: nullSlot, ptr: from });
        const to = choose(below(index, fixed), passedAt(index), address(elements, integer('sub', index, fixed)));
        instructions.push({ kind: 'store', value, ptr: to }, { kind: 'store', value: integer('add', index, constant(1)), ptr: position },
            { kind: 'br', label: 'rest_next' }, { kind: 'label', text: 'rest_call' });
        const array = emitArrayInstance(context);
        setArrayData(context, array, data, packed);
        instructions.push({ kind: 'store', value: cast(context, 'bitcast', array, slotType), ptr: passedAt(fixed) });
        const table = address(passed, own);
        const left = integer('sub', arity, own);
        const wide = context.nextSSA(), others = context.nextSSA();
        instructions.push({ kind: 'cast', op: 'zext', result: wide, value: left, toType: i64Type },
            { kind: 'cast', op: 'inttoptr', result: others, value: ssa(wide, i64Type), toType: slotType });
        const hasOthers = below(own, arity);
        // (with six parameters or fewer the last of them is before the table, and nothing reads it)
        instructions.push({ kind: 'store', value: ssa(others, slotType), ptr: table });
        const slots: LLVMIRValue[] = [];
        for (let i = 0; i < ownSlots; i++)
            slots.push(load(address(passed, constant(i)), slotType));
        slots.push(choose(hasOthers, cast(context, 'bitcast', table, bytePointer), { kind: 'const-null', type: bytePointer }));
        instructions.push({ kind: 'ret', value: callWith(context, ssa('fn', bytePointer), ssa(closureSignature[0]!.name, bytePointer), slots) });
    }
    finally
    {
        context.currentBlock = outer;
    }
}

/** `callEntry` for arguments given one by one, whatever the closure takes: the first `given` of `slots`, the others stand for omitted ones */
export function callEntryOneByOne(context: LLVMCodeGenContext, fn: LLVMIRValue, environment: LLVMIRValue, flags: LLVMIRValue, slots: LLVMIRValue[], given: number): LLVMIRValue
{
    ensurePackingCall(context);
    const passed = closureArguments(context, slots);
    const instructions = context.currentBlock!.instructions;
    const restBit = context.nextSSA();
    instructions.push({ kind: 'binop', op: 'and', result: restBit, type: i32Type, left: flags, right: constant(restFlag) });
    const isRest = context.nextSSA();
    instructions.push({ kind: 'icmp', result: isRest, type: i32Type, cond: 'ne', left: ssa(restBit, i32Type), right: constant(0) });
    const restLabel = context.nextLabel('call_rest'), plainLabel = context.nextLabel('call_plain'), endLabel = context.nextLabel('call_end');
    instructions.push({ kind: 'condbr', condition: ssa(isRest, i1Type), thenLabel: restLabel, elseLabel: plainLabel }, { kind: 'label', text: restLabel });
    const packed = context.nextSSA();
    instructions.push({
        kind: 'call', result: packed, func: { kind: 'var', name: packingCall.name, type: { kind: 'function', returnType: slotType, parameters: packingCall.parameters } },
        args: [fn, flags, constant(given), environment, ...passed], type: slotType,
    });
    instructions.push({ kind: 'br', label: endLabel }, { kind: 'label', text: plainLabel });
    const plain = callWith(context, fn, environment, passed);
    instructions.push({ kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
    const result = context.nextSSA();
    instructions.push({ kind: 'phi', result, type: slotType, incomings: [{ value: ssa(packed, slotType), label: restLabel }, { value: plain, label: plainLabel }] });
    return ssa(result, slotType);
}
