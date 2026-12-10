/**
 * What the slots of an array hold, as a code the runtime can read (`Value.element`, value.tsn). Typed code never needs
 * it: it is written into the array header only where a typed array becomes `any`. Four bits per level of nesting
 * (`number[][]` is `array | double << 4`); 0 means the slots are tagged boxes already.
 */
import { getSemanticType, lowerSemanticType } from './plugins/type-inference/inferred-type.js';
import type { LLVMTypeInferenceContext } from './emit-plugin.js';
import type { LLVMIRType, LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import { arrayElementOf, type Type } from '../semantic/plugins/type-inference/_types.js';
import { arrayStructName, boxTagOfStruct } from '../runtime-classes.js';
import type { LocatedASTNode } from '../../shared/extensions.js';

enum SlotKind { boxed = 0, double = 1, signed = 2, unsigned = 3, boolean = 4, string = 5, object = 6, array = 7, closure = 8, pointer = 9 }

/**
 * Whether an array has to say what its slots hold. Not where a slot is a `JSValue` that says what it is itself: a number (boxed), a plain
 * object, a function or an array (their header). It does where a slot holds a bare word: a string (typed code stores the pointer; only
 * the array knows it is one), a boolean, a native integer, a `Map`, a raw pointer. Those go when typed stores tag them (JSVALUE_REFACTOR_PLAN.md,
 * step 5 and 6).
 */
export function arrayKindsNeeded(code: number): boolean
{
    for (; code > 0; code = Math.floor(code / 16))
    {
        const kind = code % 16;
        if (kind !== SlotKind.boxed && kind !== SlotKind.double && kind !== SlotKind.object && kind !== SlotKind.string && kind !== SlotKind.array && kind !== SlotKind.closure)
            return true;
    }
    return false;
}

/** the code to write in the header of an array whose slots hold `code`: 0 when the slots speak for themselves */
export function arrayKindsOf(code: number): number
{
    return arrayKindsNeeded(code) ? code : 0;
}

/** slots of different types, stored raw: the runtime shows each as an opaque pointer */
export const opaqueSlots: number = SlotKind.pointer;

/**
 * Whether `toSlot` (slots.ts) makes a value of this type a slot that says what it is: a box, a plain object, a function or an array (their header),
 * a string or a boolean (tagged), a number (boxed). A native integer, a raw pointer or a native object is a bare word: a literal of mixed elements
 * holding one is opaque.
 */
export function slotSpeaksForItself(type: LLVMIRType): boolean
{
    if (type.kind === 'i1' || type.kind === 'jsvalue')
        return true;
    const kind = slotKind(type);
    return kind === SlotKind.boxed && type.kind === 'ptr' || kind === SlotKind.double || kind === SlotKind.string || kind === SlotKind.object
        || kind === SlotKind.array || kind === SlotKind.closure;
}

export function slotKind(type: LLVMIRType): number
{
    switch (type.kind)
    {
        case 'double': case 'float': return SlotKind.double;
        case 'i8': case 'i16': case 'i32': case 'i64': return SlotKind.signed;
        case 'u8': case 'u16': case 'u32': case 'u64': return SlotKind.unsigned;
        case 'i1': return SlotKind.boolean;
        case 'jsvalue': return SlotKind.pointer;
        case 'ptr':
            if (type.to.kind !== 'struct')
                return SlotKind.pointer;
            if (type.to.name === 'class.Value')
                return SlotKind.boxed;
            if (type.to.name === 'class.ECMAScriptString')
                return SlotKind.string;
            if (type.to.name === 'class.Closure')
                return SlotKind.closure;
            if (type.to.name.startsWith(arrayStructName()))
                return SlotKind.array;
            // only a plain object can be walked at run time; a class with a tag of its own is its own kind
            return type.to.name === 'class.JSObject' ? SlotKind.object : boxTagOfStruct(type.to.name) ?? SlotKind.pointer;
        default: return SlotKind.boxed;
    }
}

function kindsOf(arrayType: Type<any> | undefined, context: LLVMTypeInferenceContext, depth = 0): number | undefined
{
    const element = arrayType ? arrayElementOf(arrayType as never) as Type<any> | undefined : undefined;
    const code = element && depth <= 5 ? slotCodeOf(element, context, depth) : undefined;
    return code !== undefined && depth === 0 ? arrayKindsOf(code) || undefined : code;
}

/** how a slot holding an `element` is read, `undefined` when that is not known */
export function slotCodeOf(element: Type<any>, context: LLVMTypeInferenceContext, depth = 0): number | undefined
{
    if (element.kind === 'typeParam')
        return undefined;
    const plain = element.kind === 'literal' ? element.parent : element;
    const lowered = lowerSemanticType(plain as never, context) as { kind: string; name?: string; native?: LLVMIRType } | undefined;
    // a `number` is a double wherever it is stored in a slot
    const native = lowered?.kind === 'native' ? lowered.native
        : plain.kind === 'primitive' && plain.name === 'number' ? { kind: 'double' } as LLVMIRType : undefined;
    if (!native)
        return undefined;
    const kind = slotKind(native);
    return kind === SlotKind.array ? kind + 16 * (kindsOf(element, context, depth + 1) ?? 0) : kind;
}

const isArrayPointer = (type: LLVMIRType): boolean => type.kind === 'ptr' && type.to.kind === 'struct' && !!type.to.name?.startsWith(arrayStructName());

/** remembers on an emitted array value what its slots hold (no code: `boxValue` uses it if the value becomes `any`) */
export function describeArray(value: LLVMIRValue, node: LocatedASTNode, emitting: { executedPhases: unknown }, context: LLVMTypeInferenceContext | undefined): LLVMIRValue
{
    // (a literal built for `any` holds boxes, whatever its elements were typed)
    if (!context || !isArrayPointer(value.type) || (node as { boxedElements?: boolean }).boxedElements)
        return value;
    const arrayKinds = kindsOf((node as { ownArrayType?: Type<any> }).ownArrayType ?? getSemanticType(emitting as unknown as LLVMTypeInferenceContext, node as never) as Type<any> | undefined, context);
    return arrayKinds === undefined ? value : { ...value, arrayKinds } as unknown as LLVMIRValue;
}
