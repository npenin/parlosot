import { irKind, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { LocatedASTNode } from '../../../../shared/extensions.js';
import { arrayLayoutOf } from '../../../semantic/plugins/type-inference/_implicit-casts.js';
import { ArrayClassType, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import type { WithConstructorRest } from '../../../semantic/plugins/type-inference/_call-spreads.js';
import { padArguments } from '../erasure.js';
import { bytePointer } from '../statements/closure-types.js';
import { lowerSemanticType } from '../type-inference/inferred-type.js';
import { callTypedArray, emitAppendAll, emitArrayPush, emitArrayValues, isTypedArrayStruct } from './array-emit.js';

// The arguments a `...rest` parameter takes, collected into the one array it is

export function argumentNode(argument: unknown): LocatedASTNode
{
    const node = argument as { type?: string; source?: unknown };
    return (node.type === 'spread' ? node.source : argument) as LocatedASTNode;
}

/** is the argument written `...xs`? */
export const isSpreadArgument = (argument: unknown): boolean => (argument as { type?: string }).type === 'spread';

/** the array a rest parameter receives: the trailing arguments, with every `...xs` among them (`spread`) appended element by element */
export function emitRestArray(context: LLVMCodeGenContext, values: LLVMIRValue[], spread: Set<LLVMIRValue>, elementType: LLVMIRType | undefined): LLVMIRValue
{
    let anySpread = false;
    for (const value of values)
        if (spread.has(value))
            anySpread = true;
    if (!anySpread)
        return emitArrayValues(context, elementType ? values.map(value => convertElement(context, value, elementType)) : values, elementType);
    const slot = elementType ?? bytePointer;
    const result = emitArrayValues(context, [], slot);
    for (const value of values)
    {
        if (spread.has(value))
            emitAppendAll(context, result, value, slot);
        else
            emitArrayPush(context, result, [convertElement(context, value, slot)], slot);
    }
    return result;
}

const numeric = (type: LLVMIRType): boolean => /^(?:[iu](?:8|16|32|64)|float|double)$/.test(type.kind);

/** the numeric type the elements of a rest parameter are, if they are: `push(...items: T)` with `T` replaced by `number` carries the element itself */
export function numericRestElement(type: Type<any>, typeContext: LLVMTypeInferenceContext | undefined): LLVMIRType | undefined
{
    const element = restElementSemantic(type) ?? (type.kind === 'primitive' ? type : undefined);
    const lowered = element && typeContext ? lowerSemanticType(element, typeContext) : undefined;
    return lowered?.kind === 'native' && numeric(lowered.native) ? lowered.native : undefined;
}

/**
 * The argument of a rest parameter: its values in an array, or for `...values: i32[]` in the typed array the callee reads.
 * `fallback` is the element type where the parameter's type says none.
 */
export function emitRestArgument(context: LLVMCodeGenContext, values: LLVMIRValue[], spread: Set<LLVMIRValue>, restType: Type<any>, typeContext: LLVMTypeInferenceContext | undefined, fallback: LLVMIRType | undefined): LLVMIRValue
{
    const layout = arrayLayoutOf(restType, undefined);
    const element = layout?.raw ? layout.element : restElementSemantic(restType);
    const lowered = element && typeContext ? lowerSemanticType(element, typeContext) : undefined;
    const array = emitRestArray(context, values, spread, lowered?.kind === 'native' ? lowered.native : fallback);
    const typed = layout?.raw && typeContext ? lowerSemanticType(restType, typeContext) : undefined;
    return typed?.kind === 'native' && typed.native.kind === 'ptr' && isTypedArrayStruct(typed.native.to)
        ? callTypedArray(context, typed.native.to, 'fromValues', typed.native, { name: 'items', type: array.type }, array)
        : array;
}

/** a number as the numeric element type of the array it goes into (`number` takes a `u8` as the same number, not as its bits) */
export function convertElement(context: LLVMCodeGenContext, value: LLVMIRValue, element: LLVMIRType): LLVMIRValue
{
    if (!numeric(value.type) || !numeric(element) || irKind(value.type) === irKind(element))
        return value;
    return coerceNumeric(value, element, context) ?? value;
}

/**
 * The element type of a rest parameter. Written `...xs: X[]` it is an array reference (`Array<X>`, element in `typeArgs[0]`);
 * the built-in `Array.push(...items: T)` carries the element itself, which may be a generic reference too (`Entry<K>`),
 * whose own type arguments are not the element.
 */
export function restElementSemantic(type: Type<any>): Type<any> | undefined
{
    if (type.kind !== 'typeRef')
        return undefined;
    const isArrayReference = type.name === ArrayClassType.name || !!type.name?.endsWith('[]') || (type.base?.kind === 'class' && type.base.name === ArrayClassType.name);
    if (isArrayReference)
        return type.typeArgs?.[0];
    return type.typeArgs?.length || type.base ? type : undefined;
}

/** Collects the arguments from position `index` on, which a `...rest` parameter of type `type` takes */
export class RestCollector
{
    private readonly values: LLVMIRValue[] = [];
    private readonly spread = new Set<LLVMIRValue>();

    constructor(private readonly index: number, private readonly type: Type<any>)
    {
    }

    /** the collector for a `new` or `super(..)` whose constructor takes `...rest` */
    static ofConstructor(expression: object): RestCollector | undefined
    {
        const rest = (expression as WithConstructorRest).constructorRest;
        return rest ? new RestCollector(rest.index, rest.type) : undefined;
    }

    /** whether argument `position`, written as `argument`, is one of them: then it is kept */
    takes(position: number, argument: unknown, value: LLVMIRValue): boolean
    {
        if (position < this.index)
            return false;
        if (isSpreadArgument(argument))
            this.spread.add(value);
        this.values.push(value);
        return true;
    }

    /** what is still to be passed after `given` values to a function of `parameters` (`hidden` of them before the written ones): what was left out, then the array */
    remaining(context: LLVMCodeGenContext, parameters: readonly { type: LLVMIRType }[], given: number, hidden: number): LLVMIRValue[]
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
        return [...padArguments([], parameters.slice(given, this.index + hidden)), emitRestArgument(context, this.values, this.spread, this.type, typeContext, this.values[0]?.type)];
    }
}
