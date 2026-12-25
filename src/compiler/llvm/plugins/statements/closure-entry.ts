import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { i32Type, i64Type, isPointer, type LLVMIRInstruction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { isSlotType } from '../erasure.js';
import { fromSlot, slotType, toSlot } from '../slots.js';
import { emitCall } from '../parser/array-emit.js';
import { bytePointer } from './closure-types.js';

export const cast = (context: LLVMCodeGenContext, op: 'bitcast', value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue =>
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op, result, value, toType });
    return { kind: 'ssa', name: result, type: toType };
};

/** how many arguments have a parameter of their own in the signature of a closure (with the two others, as many as arm64 passes in registers): see `closureSignature` */
export const ownSlots = 6;
const extraName = '__extra';
const undefinedSlot: LLVMIRValue = { kind: 'const-null', type: slotType };

/**
 * The one signature of a closure: its environment (or receiver), `ownSlots` arguments, `undefined` when the call gives fewer, and the
 * arguments after those: a table `{ count, arguments... }`, null when there are none. A call knows neither what the closure declares nor a
 * closure what a call gives, and calling a function through another type than its own is undefined behaviour (a trap in WebAssembly).
 */
export const closureSignature: { name: string; type: LLVMIRType }[] = [
    { name: '__env', type: bytePointer },
    { name: 'a0', type: slotType },
    { name: 'a1', type: slotType },
    { name: 'a2', type: slotType },
    { name: 'a3', type: slotType },
    { name: 'a4', type: slotType },
    { name: 'a5', type: slotType },
    { name: extraName, type: bytePointer },
];

/** the arguments of a call through `closureSignature`, after the environment */
export function closureArguments(context: LLVMCodeGenContext, slots: LLVMIRValue[]): LLVMIRValue[]
{
    const own = slots.slice(0, ownSlots);
    while (own.length < ownSlots)
        own.push(undefinedSlot);
    const extra = slots.slice(ownSlots);
    if (!extra.length)
        return [...own, { kind: 'const-null', type: bytePointer }];
    const block = emitCall(context, 'calloc', bytePointer, [
        { kind: 'const-int', value: extra.length + 1, type: i32Type },
        { kind: 'const-int', value: 8, type: i32Type },
    ]);
    const table = cast(context, 'bitcast', block, { kind: 'ptr', to: slotType });
    const count = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'inttoptr', result: count, value: { kind: 'const-int', value: extra.length, type: i64Type }, toType: slotType });
    [{ kind: 'ssa' as const, name: count, type: slotType }, ...extra].forEach((slot, i) =>
    {
        const entry = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'gep', result: entry, type: slotType, ptr: table, indices: [{ kind: 'const-int', value: i, type: i32Type }] });
        context.currentBlock!.instructions.push({ kind: 'store', value: { ...slot, type: slotType }, ptr: { kind: 'ssa', name: entry, type: { kind: 'ptr', to: slotType } } });
    });
    return [...own, block];
}

const extraArgument = 'tsn_extra_argument';

/** `tsn_extra_argument(extra, index)`: an argument of the table, `undefined` when the call did not give it */
function ensureExtraArgument(context: LLVMCodeGenContext): void
{
    if (context.module.functions.some(func => func.name === extraArgument))
        return;
    const ssa = (name: string, type: LLVMIRType): LLVMIRValue => ({ kind: 'ssa', name, type });
    const table = ssa('table', { kind: 'ptr', to: slotType });
    const extra = ssa(extraName, bytePointer);
    const index = ssa('index', i32Type);
    const flag: LLVMIRType = { kind: 'i1' };
    const instructions: LLVMIRInstruction[] = [
        { kind: 'icmp', result: 'given', type: bytePointer, cond: 'ne', left: extra, right: { kind: 'const-null', type: bytePointer } },
        { kind: 'condbr', condition: ssa('given', flag), thenLabel: 'extra_table', elseLabel: 'extra_missing' },
        { kind: 'label', text: 'extra_table' },
        { kind: 'cast', op: 'bitcast', result: 'table', value: extra, toType: table.type },
        { kind: 'load', result: 'first', type: slotType, ptr: table },
        { kind: 'cast', op: 'ptrtoint', result: 'count', value: ssa('first', slotType), toType: i64Type },
        { kind: 'cast', op: 'zext', result: 'wanted', value: index, toType: i64Type },
        { kind: 'icmp', result: 'present', type: i64Type, cond: 'ult', left: ssa('wanted', i64Type), right: ssa('count', i64Type) },
        { kind: 'condbr', condition: ssa('present', flag), thenLabel: 'extra_present', elseLabel: 'extra_missing' },
        { kind: 'label', text: 'extra_present' },
        { kind: 'binop', op: 'add', result: 'position', type: i32Type, left: index, right: { kind: 'const-int', value: 1, type: i32Type } },
        { kind: 'gep', result: 'entry', type: slotType, ptr: table, indices: [ssa('position', i32Type)] },
        { kind: 'load', result: 'value', type: slotType, ptr: ssa('entry', table.type) },
        { kind: 'ret', value: ssa('value', slotType) },
        { kind: 'label', text: 'extra_missing' },
        { kind: 'ret', value: undefinedSlot },
    ];
    context.module.functions.push({
        kind: 'function', name: extraArgument, returnType: slotType, parameters: [{ name: extraName, type: bytePointer }, { name: 'index', type: i32Type }],
        blocks: [{ kind: 'block', label: 'extra_entry', instructions }], linkage: 'linkonce_odr',
    });
}

/**
 * Every closure is called with the SAME convention, whatever its signature (`closureSignature`): parameters and result are pointer-sized
 * slots (generic `T` code cannot know the concrete types). A lifted function keeps its concrete signature; `name.__abi` is the entry
 * the closure object points to: it converts the slots to the concrete parameters, calls, and converts the result back.
 */
export function emitSlotEntry(context: LLVMCodeGenContext, concrete: { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }, asMethod = false): { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }
{
    const explicit = concrete.parameters.slice(1);
    // a method (`this` first): the entry takes the receiver where a closure takes its environment, and hands it on as `this`
    const abiName = `${concrete.name}.${asMethod ? '__mabi' : '__abi'}`;
    // also when the function returns nothing: its caller may expect a value, and gets `undefined`
    const entryFunction = { name: abiName, returnType: slotType, parameters: closureSignature };
    if (context.module.functions.some(func => func.name === abiName))
        return entryFunction;

    const block = { kind: 'block' as const, label: `${abiName}_entry`, instructions: [] as import('../../../../llvm-adapter/llvm-ir-ast.js').LLVMIRInstruction[] };
    context.module.functions.push({
        kind: 'function', ...entryFunction, blocks: [block],
        // (a lambda, or the thunk of a named function: every module that needs one has its own)
        ...(concrete.name.startsWith('lambda.') || concrete.name.endsWith('.__thunk') ? { linkage: 'internal' as const } : {}),
    });
    if (explicit.length > ownSlots)
        ensureExtraArgument(context);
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
            const slot: LLVMIRValue = i < ownSlots ? { kind: 'ssa', name: slotName(i), type: slotType }
                : emitCall(context, extraArgument, slotType, [{ kind: 'ssa', name: extraName, type: bytePointer }, { kind: 'const-int', value: i - ownSlots, type: i32Type }]);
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
