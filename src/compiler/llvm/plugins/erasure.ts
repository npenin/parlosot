import type { LLVMCodeGenContext } from '../codeGenContext.js';
import { f64Type, type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { isBoxedTypeParamName, isTypeParamName } from '../../semantic/plugins/type-inference/_inheritance.js';
import { coerceNumeric } from '../numeric-coerce.js';
import { boxingEnabled, isValuePointer } from './value-emit.js';
import { cast, fromSlot, isStringPointer, toSlot } from './slots.js';
import { irKind, isBytePointer, isPointer } from '../../../llvm-adapter/llvm-ir-ast.js';

/**
 * Generic erasure. A value whose declared type is a type parameter (`T`) is stored and passed as a
 * pointer-sized slot (`i8*`). Where it meets a concrete type (`Box<number>` -> `number`) it is converted:
 * `toSlot` / `fromSlot` (double <-> bits, integers <-> pointer-sized, pointers <-> bitcast).
 */
export function isSlotType(type: LLVMIRType | undefined): boolean
{
    return type !== undefined && isBytePointer(type);
}

/** is the declared (semantic) type a type parameter? */
export function isTypeParameter(type: Type<any> | undefined): boolean
{
    if (!type)
        return false;
    if (type.kind === 'typeParam')
        return true;
    return type.kind === 'typeRef' && !type.base && !type.modulePath && !type.typeArgs?.length && isTypeParamName(type.name);
}

/** is the declared (semantic) type the type parameter of a plain generic (a tagged box)? */
export function isBoxedTypeParameter(type: Type<any> | undefined): boolean
{
    return isTypeParameter(type) && isBoxedTypeParamName((type as { name?: string }).name);
}

/** converts `value` for passing as a parameter of type `parameter` (concrete -> slot, or numeric coercion) */
export function convertArgument(context: LLVMCodeGenContext, value: LLVMIRValue, parameter: LLVMIRType): LLVMIRValue
{
    // `any` / `unknown` boundary: box going in, unbox coming out (both are pointers, so the kind check below would pass them through)
    if (boxingEnabled(context) && isValuePointer(parameter) !== isValuePointer(value.type))
    {
        // a box stored in a plain slot (a property of a plain object, an erased `T`) stays a box
        if (isValuePointer(value.type) && isSlotType(parameter))
            return cast(context, 'bitcast', value, parameter);
        return coerceNumeric(value, parameter, context) ?? value;
    }
    if (isSlotType(parameter))
    {
        if (isSlotType(value.type))
            return value;
        // converted for what the parameter is: a `ptr` parameter takes an address, not a value
        const converted = toSlot(context, value);
        return converted ? { ...converted, type: parameter } : value;
    }
    return irKind(value.type) === irKind(parameter) ? value : coerceNumeric(value, parameter, context) ?? value;
}

/**
 * A `number` literal is emitted as an integer constant until something converts it. Before it goes into a slot
 * (which forgets the type) it must already be a double, or it would be read back as raw bits.
 */
export function concreteForSlot(context: LLVMCodeGenContext, value: LLVMIRValue, semantic: Type<any> | undefined): LLVMIRValue
{
    const isNumber = semantic !== undefined
        && (semantic.kind === 'primitive' && semantic.name === 'number'
            || semantic.kind === 'literal' && semantic.parent.kind === 'primitive' && semantic.parent.name === 'number');
    return isNumber && value.type.kind !== 'double' ? coerceNumeric(value, f64Type, context) ?? value : value;
}

/**
 * An integer going into a slot whose type at this call is `number` or `string` (`m.has(n)` with an `i32`): it goes in as a
 * number. As a bare integer it would not be equal to the same number, and would read as an address where text is expected.
 */
export function numberForSlot(context: LLVMCodeGenContext, value: LLVMIRValue, expected: LLVMIRType): LLVMIRValue
{
    if (!/^[iu](8|16|32|64)$/.test(value.type.kind) || (value as { undefinedLiteral?: boolean }).undefinedLiteral || (value as { nullLiteral?: boolean }).nullLiteral)
        return value;
    return expected.kind === 'double' || isStringPointer(expected) ? coerceNumeric(value, f64Type, context) ?? value : value;
}

/** a call returned a slot but the caller expects a concrete type */
export function convertResult(context: LLVMCodeGenContext, value: LLVMIRValue, expected: LLVMIRType | undefined): LLVMIRValue
{
    // a boxed struct (`boxValue`): the copy on the heap, copied out
    if (expected?.kind === 'struct' && (isValuePointer(value.type) || isSlotType(value.type)) && boxingEnabled(context))
    {
        const pointer = convertResult(context, value, { kind: 'ptr', to: expected });
        const loaded = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'load', result: loaded, type: expected, ptr: pointer });
        return { kind: 'ssa', name: loaded, type: expected };
    }
    // a plain generic returns a tagged box (`Value*`): the caller sees the concrete type
    if (expected && isValuePointer(value.type) && !isValuePointer(expected) && !isSlotType(expected) && boxingEnabled(context))
        return coerceNumeric(value, expected, context) ?? value;
    if (!expected || !isSlotType(value.type))
        return value;
    if (isSlotType(expected))
        return { ...value, type: expected };
    return fromSlot(context, value, expected) ?? value;
}

/** the value standing for `undefined` for a parameter of this type (what the callee's default-parameter test looks for) */
export function undefinedFor(type: LLVMIRType): LLVMIRValue
{
    return type.kind === 'double' || type.kind === 'float' ? { kind: 'const-float', value: NaN, type }
        : isPointer(type) || type.kind === 'cstring' ? { kind: 'const-null', type }
            // a missing boolean is falsy (-1 would read as true)
            : { kind: 'const-int', value: type.kind === 'i1' ? 0 : -1, type };
}

/** pads `args` with `undefined` up to the number of parameters */
export function padArguments(args: LLVMIRValue[], parameters: { type: LLVMIRType }[]): LLVMIRValue[]
{
    return [...args, ...parameters.slice(args.length).map(parameter => undefinedFor(parameter.type))];
}

/** the zero value of a type (the placeholder return of a function whose body falls off the end) */
export function zeroValue(type: LLVMIRType): LLVMIRValue
{
    return type.kind === 'double' || type.kind === 'float' ? { kind: 'const-float', value: 0, type }
        : isPointer(type) || type.kind === 'cstring' ? { kind: 'const-null', type }
            : { kind: 'const-int', value: 0, type };
}
