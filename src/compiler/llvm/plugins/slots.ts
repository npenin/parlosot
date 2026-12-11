import type { LLVMCodeGenContext } from '../codeGenContext.js';
import { boxStruct, unboxStruct } from './value-types.js';
import { f64Type, i64Type, isBytePointer, jsValueType, type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';

/**
 * Pointer-sized slots, holding a `JSValue`: how values of unknown static type (collections, generics, object properties) are stored.
 *
 * A `number` in a slot is NaN-boxed as `value.tsn` encodes it (the bits of the double plus `numberOffset`), so a reader that
 * does not know the type can use the slot as it is. An empty slot reads as NaN. A `boolean` is boxed too (`false` 6, `true` 7); an empty
 * slot reads as false. Integers (native types) stay raw. A string is its pointer with bit 0 set (JSVALUE_REFACTOR_PLAN.md);
 * the pointer to any other object is its own box. A typed `string` is always the bare pointer.
 */
export const slotType: LLVMIRType = jsValueType;

/** Byte size of one slot: the larger of a pointer and a double, 8 on every supported target. */
export const slotSize: number = 8;

/** the word of `false`; `true` is the next one */
const booleanTag: LLVMIRValue = { kind: 'const-int', value: 6, type: i64Type };
/** every bit but the string tag (allocations are aligned: bit 0 of an address is free) */
const untagMask: LLVMIRValue = { kind: 'const-int', value: -2, type: i64Type };
/** 0x0002000000000000, as JavaScriptCore */
const numberOffset: LLVMIRValue = { kind: 'const-int', value: 562949953421312, type: i64Type };

export function cast(context: LLVMCodeGenContext, op: 'bitcast' | 'inttoptr' | 'ptrtoint' | 'zext' | 'sext' | 'trunc' | 'fpext' | 'fptrunc', value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op, result, value, toType });
    return { kind: 'ssa', name: result, type: toType };
}

const integerBits = (type: LLVMIRType): number | undefined =>
{
    switch (type.kind)
    {
        case 'i1': return 1;
        case 'i8': case 'u8': return 8;
        case 'i16': case 'u16': return 16;
        case 'i32': case 'u32': return 32;
        case 'i64': case 'u64': return 64;
        default: return undefined;
    }
};

export function isStringPointer(type: LLVMIRType): boolean
{
    return type.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.ECMAScriptString';
}

/** a string pointer as a slot: tagged, the null word (an absent string) as it is */
function tagString(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue
{
    const bits = cast(context, 'ptrtoint', value, i64Type);
    const present = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'icmp', result: present, type: i64Type, cond: 'ne', left: bits, right: { kind: 'const-int', value: 0, type: i64Type } });
    const tag = cast(context, 'zext', { kind: 'ssa', name: present, type: { kind: 'i1' } }, i64Type);
    return cast(context, 'inttoptr', integerOp(context, 'or', bits, tag), slotType);
}

/** the object pointer in a slot, without its tag */
export function untagSlot(context: LLVMCodeGenContext, slot: LLVMIRValue, target: LLVMIRType): LLVMIRValue
{
    const bits = cast(context, 'ptrtoint', slot, i64Type);
    // a `ptr` may be bare already (what `Value.toPointer` returns): only the tag is cleared
    if (slot.type.kind !== 'ptr' || slot.type.to.kind !== 'struct')
        return cast(context, 'inttoptr', integerOp(context, 'and', bits, untagMask), target);
    // an object typed place may hold something else than a string (a node's `type` holds an object): that reads as
    // `undefined`, which equals no text
    const tagged = integerOp(context, 'and', bits, { kind: 'const-int', value: 1, type: i64Type });
    const masked = integerOp(context, 'and', bits, untagMask);
    const isText = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'icmp', result: isText, type: i64Type, cond: 'ne', left: tagged, right: { kind: 'const-int', value: 0, type: i64Type } });
    const kept = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'select', result: kept, condition: { kind: 'ssa', name: isText, type: { kind: 'i1' } },
        trueValue: masked, falseValue: { kind: 'const-int', value: 0, type: i64Type }, type: i64Type,
    });
    return cast(context, 'inttoptr', { kind: 'ssa', name: kept, type: i64Type }, target);
}

function integerOp(context: LLVMCodeGenContext, op: 'add' | 'sub' | 'and' | 'or', bits: LLVMIRValue, offset: LLVMIRValue): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'binop', op, result, type: i64Type, left: bits, right: offset });
    return { kind: 'ssa', name: result, type: i64Type };
}

/** any other NaN pattern could wrap around when the offset is added, and read back as a pointer */
function canonicalNaN(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue
{
    const isNaN = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'fcmp', result: isNaN, type: f64Type, cond: 'uno', left: value, right: value });
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'select', result, condition: { kind: 'ssa', name: isNaN, type: { kind: 'i1' } },
        trueValue: { kind: 'const-float', value: NaN, type: f64Type }, falseValue: value, type: f64Type,
    });
    return { kind: 'ssa', name: result, type: f64Type };
}

export function toSlot(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue | undefined
{
    // the `undefined` literal is an integer sentinel until something converts it: in a slot it is the null word
    if ((value as { undefinedLiteral?: boolean }).undefinedLiteral)
        return { kind: 'const-null', type: slotType };
    const type = value.type;
    if (isStringPointer(type))
        return tagString(context, value);
    // an `i8*` is already the word: only its type changes
    if (isBytePointer(type))
        return { ...value, type: slotType };
    if (type.kind === 'ptr' || type.kind === 'cstring')
        return cast(context, 'bitcast', value, slotType);
    // a struct held by value: a copy of it on the heap
    if (type.kind === 'struct')
        return boxStruct(context, value);
    if (type.kind === 'float')
        return toSlot(context, cast(context, 'fpext', value, f64Type));
    if (type.kind === 'double')
        return cast(context, 'inttoptr', integerOp(context, 'add', cast(context, 'bitcast', canonicalNaN(context, value), i64Type), numberOffset), slotType);
    const bits = integerBits(type);
    if (bits === undefined)
        return undefined;
    if (bits === 1)
        return cast(context, 'inttoptr', integerOp(context, 'add', cast(context, 'zext', value, i64Type), booleanTag), slotType);
    const wide = bits === 64 ? value : cast(context, type.kind.startsWith('u') ? 'zext' : 'sext', value, i64Type);
    return cast(context, 'inttoptr', wide, slotType);
}

export function fromSlot(context: LLVMCodeGenContext, slot: LLVMIRValue, target: LLVMIRType): LLVMIRValue | undefined
{
    if (isBytePointer(target))
        return { ...slot, type: target };
    // only where a string is wanted: a slot read as another object type (which may be inferred wrongly, or only mean "some
    // object") can be boxed again, and nothing there could give a string its tag back
    if (isStringPointer(target))
        return untagSlot(context, slot, target);
    if (target.kind === 'ptr' || target.kind === 'cstring')
        return cast(context, 'bitcast', slot, target);
    if (target.kind === 'struct')
        return unboxStruct(context, slot, target);
    const bits = cast(context, 'ptrtoint', slot, i64Type);
    if (target.kind === 'double')
        return cast(context, 'bitcast', integerOp(context, 'sub', bits, numberOffset), f64Type);
    if (target.kind === 'float')
        return cast(context, 'fptrunc', cast(context, 'bitcast', integerOp(context, 'sub', bits, numberOffset), f64Type), target);
    const width = integerBits(target);
    if (width === undefined)
        return undefined;
    return width === 64 ? bits : cast(context, 'trunc', bits, target);
}

