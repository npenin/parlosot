import { f64Type, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { numberType, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { slotSpeaksForItself } from '../../array-kinds.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { toSlot } from '../slots.js';
import { boxValue, boxingEnabled, isValuePointer } from '../value-emit.js';

/** how the slots of a literal whose elements have different types (`["x", 5]`) are filled */
export interface MixedElements
{
    /** numeric elements are doubles: the union has a `number` */
    numbers: boolean;
    /** an element is read back as a value that says what it is (the union lowers to a box) */
    values: boolean;
}

/** `union`: the element type of the literal, `undefined` for a tuple; `values`: it lowers to a box */
export function mixedElementsOf(union: Type<any> | undefined, values: boolean): MixedElements
{
    const members = union?.kind === 'union' ? union.members as { kind: string; name?: string }[] : [];
    return { numbers: members.some(member => member.kind === 'primitive' && member.name === (numberType as { name?: string }).name), values };
}

/** `value` as the tuple position declared `position` holds it: a double where a number is, a value that says what it is where `any` or a union is */
export function asTuplePosition(context: LLVMCodeGenContext, value: LLVMIRValue, position: LLVMIRType): LLVMIRValue
{
    if (!isValuePointer(position))
        return coerceNumeric(value, position, context) ?? value;
    const absent = (value as { undefinedLiteral?: boolean }).undefinedLiteral;
    return boxingEnabled(context) && !absent && !slotSpeaksForItself(value.type) ? boxValue(context, value) ?? value : value;
}

/** `value` as the slot of a mixed literal; `opaque` when nothing in the slot tells what it is */
export function mixedSlot(context: LLVMCodeGenContext, value: LLVMIRValue, mixed: MixedElements): { slot: LLVMIRValue; opaque: boolean }
{
    // (an absent element is no number: converting it would make it NaN)
    const absent = value as { undefinedLiteral?: boolean; nullLiteral?: boolean };
    // (a boolean next to a number stays a boolean: `[2, true]` is not `[2, 1]`; a boxed value is one already)
    if (mixed.numbers && !absent.undefinedLiteral && value.type.kind !== 'i1' && !isValuePointer(value.type))
        value = coerceNumeric(value, f64Type, context) ?? value;
    // a slot read as a value tells `null` from `undefined`, and a native object (`/a/`, a `Map`) from a plain one
    if (boxingEnabled(context) && (absent.nullLiteral || mixed.values && !absent.undefinedLiteral && !slotSpeaksForItself(value.type)))
        value = boxValue(context, value) ?? value;
    return { slot: toSlot(context, value) ?? value, opaque: !slotSpeaksForItself(value.type) };
}
