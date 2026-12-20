import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { f64Type, i1Type } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { NewExpression } from '../../../../parser/expressions/new-expression.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import { templateOf } from '../../../runtime-classes.js';
import { i8Type, i32Type, isValue, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { lowerSemanticType, getSemanticType } from '../type-inference/inferred-type.js';
import { lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { LLVMEmitPlugin, type CompilerResult, type ILLVMEmitPlugin } from '../../emit-plugin.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { cast, fromSlot, slotSize, slotType, toSlot } from '../slots.js';
import { declareRuntimeFunction } from '../runtime-declare.js';
import { boxValue, boxingEnabled, isValuePointer, valuePointer } from '../value-emit.js';
import { arrayKindsOf, opaqueSlots, slotKind, slotSpeaksForItself } from '../../array-kinds.js';
import { arrayStructName } from '../../../runtime-classes.js';
import { arrayHeader } from '../../object-header.js';
import { arrayElementOf } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { irKind, isBytePointer, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

// the layout of the array class (`ecmascript-array.tsn`); only its name is configuration
const arrayLayout = {
    kind: 'struct',
    fields: new Map<string, LLVMIRType>([
        // what the object is (object-header.ts)
        ['header', i32Type],
        ['data', { kind: 'ptr', to: i8Type }],
        ['length', i32Type],
        // what the slots hold, set where the array becomes `any` (array-kinds.ts)
        ['kind', i32Type],
        // how many slots `data` has room for (0: not known; `push` then asks the allocator once)
        ['capacity', i32Type],
        // own properties besides the elements, once there is one
        ['props', { kind: 'ptr', to: i8Type }],
    ]),
} as const;
/** bytes of an array object */
const arraySize = 40;
const arrayStructType = () => ({ ...arrayLayout, name: arrayStructName() });
const arrayPointerType = (): LLVMIRType => ({ kind: 'ptr', to: arrayStructType() });
const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };

export function ensureRuntimeFunction(context: LLVMCodeGenContext, name: string, returnType: LLVMIRType, parameters: LLVMIRType[]): void
{
    if (context.module.functions.some(func => func.name === name))
        return;

    context.module.functions.push({
        kind: 'function',
        name,
        returnType,
        parameters: parameters.map((type, index) => ({ name: `arg${index}`, type })),
        blocks: [],
        linkage: 'external',
    });
}

export function emitCall(
    context: LLVMCodeGenContext,
    name: string,
    returnType: LLVMIRType,
    args: LLVMIRValue[],
): LLVMIRValue
{
    const result = context.nextSSA();
    ensureRuntimeFunction(context, name, returnType, args.map(arg => arg.type));
    context.currentBlock!.instructions.push({
        kind: 'call',
        result,
        func: {
            kind: 'var',
            name: `@${name}`,
            type: {
                kind: 'function',
                returnType,
                parameters: args.map((arg, index) => ({ name: `arg${index}`, type: arg.type })),
            },
        },
        args,
        type: returnType,
    });
    return { kind: 'ssa', name: result, type: returnType };
}

/**
 * Whether an array of `type` elements keeps them raw, at their own width, instead of as slots. The one place that decides it
 * (JSVALUE_REFACTOR_PLAN.md, the array class, stage 1): nothing is raw yet, every element is one slot (see slots.ts).
 */
export function storesRaw(_type: LLVMIRType): boolean
{
    return false;
}

const byteSizes: Partial<Record<LLVMIRType['kind'], number>> = { i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, float: 4, i64: 8, u64: 8, double: 8, i1: 1 };

/** Byte size of one array element: one slot, or its own width where `storesRaw`. */
export function sizeOfElement(type: LLVMIRType): number
{
    return storesRaw(type) ? byteSizes[type.kind] ?? slotSize : slotSize;
}

/** the width of the type itself, as a `RawPointer<T>` is indexed by it (the `stride`); `undefined` when it is not a scalar */
export function strideOf(type: LLVMIRType): number | undefined
{
    return type.kind === 'ptr' || type.kind === 'jsvalue' ? slotSize : byteSizes[type.kind];
}

/** Pointer to element `index` of the raw data pointer `data` (an `i8*`): a slot, or a raw element of `elementType` where `storesRaw`. */
/** an unsigned index (`u8`, `u16`, `u32`) widened with zeros: a `getelementptr` reads its indexes as signed, so `250 as u8` would be -6 */
export function unsignedIndex(context: LLVMCodeGenContext, index: LLVMIRValue): LLVMIRValue
{
    return index.type.kind === 'u8' || index.type.kind === 'u16' || index.type.kind === 'u32'
        ? cast(context, 'zext', index, { kind: 'i64' })
        : index;
}

export function slotAddress(context: LLVMCodeGenContext, data: LLVMIRValue, index: LLVMIRValue, elementType?: LLVMIRType): LLVMIRValue
{
    const stored = elementType && storesRaw(elementType) ? elementType : slotType;
    const elements = emitCast(context, data, { kind: 'ptr', to: stored });
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'gep', result, type: stored, ptr: elements, indices: [index] });
    return { kind: 'ssa', name: result, type: { kind: 'ptr', to: stored } };
}

/** Reads element `index` (an integer value) of the array data `data` (an `i8*`), converted to `elementType`. */
export function loadElement(context: LLVMCodeGenContext, data: LLVMIRValue, index: LLVMIRValue, elementType: LLVMIRType): LLVMIRValue
{
    const address = slotAddress(context, data, index, elementType);
    if (storesRaw(elementType))
    {
        const raw = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'load', result: raw, type: elementType, ptr: address });
        return { kind: 'ssa', name: raw, type: elementType };
    }
    const slot = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: slot, type: slotType, ptr: address });
    const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: slotType };
    return fromSlot(context, slotValue, elementType) ?? slotValue;
}

/**
 * `loadElement` of the array `source` for a reference element type: past either end it reads as `undefined` (a null slot),
 * not as whatever sits next to the elements. (`undefined` of a number or boolean element has no representation here.)
 */
export function loadElementInRange(context: LLVMCodeGenContext, source: LLVMIRValue, data: LLVMIRValue, index: LLVMIRValue, elementType: LLVMIRType): LLVMIRValue
{
    const instructions = () => context.currentBlock!.instructions;
    const ssa = (type: LLVMIRType): { name: string; value: LLVMIRValue } => { const name = context.nextSSA(); return { name, value: { kind: 'ssa', name, type } }; };
    const slotPointer: LLVMIRType = { kind: 'ptr', to: slotType };
    const absent = ssa(slotPointer);
    instructions().push({ kind: 'alloca', result: absent.name, type: slotType });
    instructions().push({ kind: 'store', value: { kind: 'const-null', type: slotType }, ptr: absent.value });
    // (the pointer first: temporaries are numbered in the order they are written)
    const lengthField = emitArrayFieldPointer(context, source, 1, i32Type);
    const length = ssa(i32Type);
    instructions().push({ kind: 'load', result: length.name, type: i32Type, ptr: lengthField });
    // unsigned: a negative index is past the end too
    const inRange = ssa(i1Type);
    instructions().push({ kind: 'icmp', result: inRange.name, type: i32Type, cond: 'ult', left: index, right: length.value });
    const element = slotAddress(context, data, index, elementType);
    const address = ssa(slotPointer);
    instructions().push({ kind: 'select', result: address.name, condition: inRange.value, trueValue: element, falseValue: absent.value, type: slotPointer });
    const slot = ssa(slotType);
    instructions().push({ kind: 'load', result: slot.name, type: slotType, ptr: address.value });
    return fromSlot(context, slot.value, elementType) ?? slot.value;
}

/** Writes `value` (already of the element type) as element `index` of the array data `data` (an `i8*`). */
export function storeElement(context: LLVMCodeGenContext, data: LLVMIRValue, index: LLVMIRValue, value: LLVMIRValue): void
{
    const address = slotAddress(context, data, index, value.type);
    const stored = storesRaw(value.type) ? value : toSlot(context, value) ?? value;
    context.currentBlock!.instructions.push({ kind: 'store', value: stored, ptr: address });
}

/** Element type of the array expression `node`, from its semantic `T[]` type. */
export function arrayElementType(context: LLVMCodeGenContext, node: unknown): LLVMIRType | undefined
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    if (!typeContext)
        return undefined;
    const semanticType = getSemanticType(typeContext, node as LocatedASTNode);
    const element = arrayElementOf(semanticType);
    const lowered = element ? lowerSemanticType(element, typeContext) : undefined;
    return lowered?.kind === 'native' ? lowered.native : undefined;
}

/** Converts a value to the array's element type (numeric conversion, else bitcast). */
function coerceElement(context: LLVMCodeGenContext, value: LLVMIRValue, elementType: LLVMIRType): LLVMIRValue
{
    if (irKind(value.type) === irKind(elementType) && !isPointer(value.type))
        return value;
    return coerceNumeric(value, elementType, context) ?? emitCast(context, value, elementType);
}

function emitCast(context: LLVMCodeGenContext, value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue
{
    if (isBytePointer(value.type) && isBytePointer(toType))
        return { ...value, type: toType };
    if (value.type.kind === toType.kind
        && value.type.kind === 'ptr'
        && toType.kind === 'ptr'
        && (value.type.to === toType.to
            || value.type.to.kind === 'struct'
            && toType.to.kind === 'struct'
            && value.type.to.name === toType.to.name))
        return value;
    if (irKind(value.type) === irKind(toType) && !isPointer(value.type))
        return value;

    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'cast',
        op: 'bitcast',
        result,
        value,
        toType,
    });
    return { kind: 'ssa', name: result, type: toType };
}

function storeHeader(context: LLVMCodeGenContext, instance: LLVMIRValue): void
{
    // (field -1 of the numbering above)
    context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: arrayHeader, type: i32Type }, ptr: emitFieldPointer(context, instance, -1, i32Type) });
}

function emitFieldPointer(context: LLVMCodeGenContext, instance: LLVMIRValue, index: number, fieldType: LLVMIRType): LLVMIRValue
{
    // an array handed over by another module (a getter result, say) may be the first thing this module sees of `%class.Array`
    ensureArrayType(context);
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep',
        result,
        type: arrayStructType(),
        ptr: instance,
        indices: [
            { kind: 'const-int', value: 0, type: i32Type },
            // (after the header)
            { kind: 'const-int', value: index + 1, type: i32Type },
        ],
    });
    return { kind: 'ssa', name: result, type: { kind: 'ptr', to: fieldType } };
}

/** Declares the `%class.Array` type in the module (other struct types, e.g. Map / Set, refer to it). */
export function ensureArrayType(context: LLVMCodeGenContext): void
{
    if (!context.module.globals.some(global => global.name === arrayStructName()))
        context.module.globals.push({ kind: 'global', name: arrayStructName(), type: arrayStructType() });
}

export function isLLVMArrayType(type: LLVMIRType | undefined): boolean
{
    return type?.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === arrayStructName();
}

export function emitArrayValues(
    context: LLVMCodeGenContext,
    values: LLVMIRValue[],
    givenElementType?: LLVMIRType,
): LLVMIRValue
{
    const elementType: LLVMIRType = givenElementType ?? (values.length > 0 ? values[0]!.type : i8Type);
    ensureRuntimeFunction(context, 'calloc', bytePointer, [i32Type, i32Type]);
    if (!context.module.globals.some(global => global.name === arrayStructName()))
    {
        context.module.globals.push({
            kind: 'global',
            name: arrayStructName(),
            type: arrayStructType(),
        });
    }

    const elementSize = sizeOfElement(elementType);
    const instance = emitCast(context, emitCall(context, 'calloc', bytePointer, [
        { kind: 'const-int', value: 1, type: i32Type },
        { kind: 'const-int', value: arraySize, type: i32Type },
    ]), arrayPointerType());
    const data = emitCall(context, 'calloc', bytePointer, [
        { kind: 'const-int', value: values.length, type: i32Type },
        { kind: 'const-int', value: elementSize, type: i32Type },
    ]);

    storeHeader(context, instance);
    context.currentBlock!.instructions.push({
        kind: 'store',
        value: data,
        ptr: emitFieldPointer(context, instance, 0, bytePointer),
    });
    context.currentBlock!.instructions.push({
        kind: 'store',
        value: { kind: 'const-int', value: values.length, type: i32Type },
        ptr: emitFieldPointer(context, instance, 1, i32Type),
    });

    // what the slots hold, known here for what the literal was built from (an empty one is described where it becomes `any`)
    const kinds = values.length ? arrayKindsOf(slotKind(elementType)) : 0;
    if (kinds)
        context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: kinds, type: i32Type }, ptr: emitFieldPointer(context, instance, 2, i32Type) });

    for (let index = 0; index < values.length; index++)
        storeElement(context, data, { kind: 'const-int', value: index, type: i32Type }, coerceElement(context, values[index]!, elementType));
    return instance;
}

export class ArrayEmitPlugin extends LLVMEmitPlugin<Located & NewExpression<any>>
{
    can_emit(node: LocatedASTNode): node is Located & NewExpression<any>
    {
        return 'type' in node
            && node.type === ExpressionType.NewExpression
            && 'newType' in node
            && node.newType === '[';
    }

    /** a literal with a spread, built by appending: the array, or what stopped it */
    private emitAppendedLiteral(expression: Located & NewExpression<any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin, loweredElementType: LLVMIRType, mixedElements: boolean, semanticType: Type<any> | undefined): LLVMIRValue | CompilerResult
    {
        const result = emitArrayValues(context, [], loweredElementType);
        for (const entry of expression.init)
        {
            const source = entry.source as unknown as { type?: string; source?: ASTNode; argument?: ASTNode };
            const isSpread = source.type === 'spread';
            const valueNode = (isSpread ? source.source ?? source.argument : entry.source) as unknown as LocatedASTNode;
            const emitted = walker.emit(valueNode, context, walker);
            if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                return context.reportRecoverableError('Array element did not produce an LLVM value', expression.loc);
            if (isSpread)
                emitAppendAll(context, result, emitted.output, loweredElementType);
            else if (mixedElements)
            {
                // elements of different types are slots, as in a literal without a spread: a number is a double first
                let element = emitted.output;
                const isBooleanElement = (element.type as { kind: string }).kind === 'i1';
                const absent = element as { undefinedLiteral?: boolean };
                const unionHasNumber = semanticType?.kind === 'typeRef' && semanticType.typeArgs?.[0]?.kind === 'union'
                    && (semanticType.typeArgs[0] as { members: { kind: string; name?: string }[] }).members.some(member => member.kind === 'primitive' && member.name === 'number');
                if (unionHasNumber && !absent.undefinedLiteral && !isBooleanElement)
                    element = coerceNumeric(element, f64Type, context) ?? element;
                emitArrayPush(context, result, [toSlot(context, element) ?? element], loweredElementType);
            }
            else
                emitArrayPush(context, result, [coerceElement(context, emitted.output, loweredElementType)], loweredElementType);
        }
        return result;
    }

    /** `[1, 2]` where a `TypedArray<T>` is declared: built in place (`length`, then `data` of `length * stride` bytes holding the elements raw), `undefined` when it is not one */
    private emitTypedArrayLiteral(expression: Located & NewExpression<any>, semanticType: Type<any> | undefined, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin, typeContext: LLVMTypeInferenceContext): CompilerResult | undefined
    {
        const named = semanticType as { kind?: string; name?: string; base?: { name?: string; cloneTypeArgs?: Type<any>[] }; typeArgs?: Type<any>[]; cloneTypeArgs?: Type<any>[] } | undefined;
        // (the copy made for the element type, `TypedArray$u32`, is named by reference, or is the class itself)
        const className = named?.base?.name ?? named?.name;
        if (!named || !className || templateOf(className) !== 'TypedArray')
            return undefined;
        // (a copy named by reference: the class it stands for remembers the element it was made for)
        const resolved = lookupRegisteredClass(className) as { cloneTypeArgs?: Type<any>[] } | undefined;
        const elementArgument = named.typeArgs?.[0] ?? named.cloneTypeArgs?.[0] ?? named.base?.cloneTypeArgs?.[0] ?? resolved?.cloneTypeArgs?.[0];
        if (!elementArgument)
            return undefined;
        const element = lowerSemanticType(elementArgument, typeContext);
        const lowered = lowerSemanticType(semanticType as never, typeContext);
        if (element?.kind !== 'native' || lowered?.kind !== 'native' || lowered.native.kind !== 'ptr' || lowered.native.to.kind !== 'struct')
            return undefined;
        const structType = lowered.native.to;
        const width = strideOf(element.native);
        if (width === undefined)
            return undefined;
        const call = (name: string, parameter: { name: string; type: LLVMIRType }, argument: LLVMIRValue) =>
            callTypedArray(context, structType, name, lowered.native, parameter, argument);
        // `[...a, 1]`: appended into an array first, which the class then copies (`TypedArray.fromValues`)
        if (expression.init.some(entry => (entry.source as { type?: string }).type === 'spread'))
        {
            const appended = this.emitAppendedLiteral(expression, context, walker, element.native, false, undefined);
            if ('success' in appended)
                return appended;
            return context.pass(call('fromValues', { name: 'items', type: appended.type }, appended));
        }
        const values: LLVMIRValue[] = [];
        for (const entry of expression.init)
        {
            const emitted = walker.emit(entry.source as unknown as LocatedASTNode, context, walker);
            if (!emitted.success || !emitted.output || !isValue(emitted.output))
                return emitted.success ? context.reportRecoverableError('Array element did not produce a value', expression.loc) : emitted;
            values.push(coerceElement(context, emitted.output, element.native));
        }
        // the array (and its buffer) is made by the class itself, `TypedArray.ofLength(n)`; the elements are then stored through its `data`
        const lengthType: LLVMIRType = { kind: 'u32' };
        const typedInstance = call('ofLength', { name: 'length', type: lengthType }, { kind: 'const-int', value: values.length, type: lengthType });
        const dataField = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'gep', result: dataField, type: structType, ptr: typedInstance,
            indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: context.getFieldIndex(structType as never, 'data'), type: i32Type }],
        });
        const dataPointerType: LLVMIRType = { kind: 'ptr', to: element.native };
        const loadedData = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'load', result: loadedData, type: dataPointerType, ptr: { kind: 'ssa', name: dataField, type: { kind: 'ptr', to: dataPointerType } } });
        const typedData: LLVMIRValue = { kind: 'ssa', name: loadedData, type: dataPointerType };
        values.forEach((value, index) =>
        {
            const address = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'gep', result: address, type: element.native, ptr: typedData, indices: [{ kind: 'const-int', value: index, type: i32Type }] });
            context.currentBlock!.instructions.push({ kind: 'store', value, ptr: { kind: 'ssa', name: address, type: { kind: 'ptr', to: element.native } } });
        });
        return context.pass(typedInstance);
    }

    emit(expression: Located & NewExpression<any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        if (expression.newType !== '[')
            return context.reportRecoverableError('Only array literal emission is supported for this expression', expression.loc);

        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const semanticType = getSemanticType(typeContext!, expression);
        // a literal stored into a `u32[]` (a `TypedArray<u32>`): the typed array itself, its elements raw
        const typed = this.emitTypedArrayLiteral(expression, (expression as { typedArrayTarget?: Type<any> }).typedArrayTarget ?? semanticType, context, walker, typeContext!);
        if (typed)
            return typed;
        // elements of a union (`["x", 5]`) are untagged slots, whatever the union lowers to elsewhere
        const lowerableElementType = semanticType?.kind === 'typeRef' && semanticType.typeArgs?.[0]
            ? lowerSemanticType(semanticType.typeArgs[0], typeContext!)
            : undefined;
        const elementType = semanticType?.kind === 'typeRef' && semanticType.typeArgs?.[0]?.kind === 'union'
            && lowerableElementType?.kind === 'native' && isValuePointer(lowerableElementType.native) ? undefined : lowerableElementType;
        const firstElement = expression.init[0]?.source as ExpressionLite | undefined;
        const inferredElementType = elementType?.kind === 'native'
            ? elementType.native
            : (firstElement ? context.getType(firstElement) : undefined) ?? i8Type;
        // an empty literal whose element type was never inferred (`void`): no elements yet, keep a pointer-sized slot
        // `["x", 5]`: elements of different types (an unlowerable union) are stored as slots, the layout of a tuple
        // a literal built for `any` holds boxes, however mixed its elements are
        const boxed = !!(expression as { boxedElements?: boolean }).boxedElements && boxingEnabled(context);
        const mixedElements = !boxed && (semanticType?.kind === 'tuple' || semanticType?.kind === 'typeRef' && semanticType.typeArgs?.[0]?.kind === 'union' && !elementType);
        const isVoidElement = (inferredElementType as { kind: string }).kind === 'void';
        const loweredElementType = boxed ? valuePointer
            : mixedElements || isVoidElement ? bytePointer : inferredElementType;
        const elementSize = sizeOfElement(loweredElementType);

        // `[...xs, 1, ...ys]`: built by appending
        if (expression.init.some(entry => (entry.source as { type?: string }).type === 'spread'))
        {
            const appended = this.emitAppendedLiteral(expression, context, walker, loweredElementType, mixedElements, semanticType);
            return 'success' in appended ? appended : context.pass(appended);
        }

        ensureRuntimeFunction(context, 'calloc', bytePointer, [i32Type, i32Type]);

        if (!context.module.globals.some(global => global.name === arrayStructName()))
        {
            context.module.globals.push({
                kind: 'global',
                name: arrayStructName(),
                type: arrayStructType(),
            });
        }

        const instance = emitCall(context, 'calloc', bytePointer, [
            { kind: 'const-int', value: 1, type: i32Type },
            { kind: 'const-int', value: arraySize, type: i32Type },
        ]);
        const typedInstance = emitCast(context, instance, arrayPointerType());

        const data = emitCall(context, 'calloc', bytePointer, [
            { kind: 'const-int', value: expression.init.length, type: i32Type },
            { kind: 'const-int', value: elementSize, type: i32Type },
        ]);

        storeHeader(context, typedInstance);
        const dataField = emitFieldPointer(context, typedInstance, 0, bytePointer);
        context.currentBlock!.instructions.push({ kind: 'store', value: data, ptr: dataField });
        const lengthField = emitFieldPointer(context, typedInstance, 1, i32Type);
        context.currentBlock!.instructions.push({
            kind: 'store',
            value: { kind: 'const-int', value: expression.init.length, type: i32Type },
            ptr: lengthField,
        });
        // (an empty literal is described where it becomes `any`, once its element type matters)
        const kinds = mixedElements || !expression.init.length ? 0 : arrayKindsOf(slotKind(loweredElementType));
        if (kinds)
            context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: kinds, type: i32Type }, ptr: emitFieldPointer(context, typedInstance, 2, i32Type) });
        // mixed slots that say what they are (boxes, plain objects, strings, numbers) are read as they are, seen as `any`
        let opaque = false;

        for (let index = 0; index < expression.init.length; index++)
        {
            const itemResult = walker.emit(expression.init[index]!.source as ASTNode as LocatedASTNode, context, walker);
            if (!itemResult?.success || !itemResult.output || !isValue(itemResult.output))
                return context.reportRecoverableError(`Array element ${index} did not produce an LLVM value`, expression.loc);

            let tupleElement = itemResult.output;
            if (semanticType?.kind === 'tuple' && typeContext)
            {
                // a literal `5` in a `[string, number]` slot must hold a double
                const declared = semanticType.elements[index]?.type;
                const lowered = declared ? lowerSemanticType(declared, typeContext) : undefined;
                if (lowered?.kind === 'native')
                    tupleElement = coerceNumeric(tupleElement, lowered.native, context) ?? tupleElement;
            }
            // `["z", 4]` without a tuple annotation: a `number` member of the union means numeric values are doubles
            let unionHasNumber = false;
            if (mixedElements && semanticType?.kind === 'typeRef' && semanticType.typeArgs?.[0]?.kind === 'union')
                for (const unionMember of (semanticType.typeArgs[0] as { members: { kind: string; name?: string }[] }).members)
                    if (unionMember.kind === 'primitive' && unionMember.name === 'number')
                        unionHasNumber = true;
            // (an absent element is no number: converting it would make it NaN)
            const absent = tupleElement as { undefinedLiteral?: boolean; nullLiteral?: boolean };
            // (a boolean next to a number stays a boolean: `[2, true]` is not `[2, 1]`)
            const isBooleanElement = (tupleElement.type as { kind: string; bits?: number }).kind === 'i1';
            if (unionHasNumber && !absent.undefinedLiteral && !isBooleanElement)
                tupleElement = coerceNumeric(tupleElement, f64Type, context) ?? tupleElement;
            // a slot read as a value tells `null` from `undefined`
            if (mixedElements && absent.nullLiteral && boxingEnabled(context))
                tupleElement = boxValue(context, tupleElement) ?? tupleElement;
            if (mixedElements && !slotSpeaksForItself(tupleElement.type))
                opaque = true;
            const item = mixedElements ? toSlot(context, tupleElement) ?? tupleElement : coerceElement(context, itemResult.output, loweredElementType);
            storeElement(context, data, { kind: 'const-int', value: index, type: i32Type }, item);
        }
        // (one bare word among them, and the slots say nothing about themselves: seen as `any` they read as opaque pointers, which nothing follows)
        if (opaque)
            context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: opaqueSlots, type: i32Type }, ptr: emitFieldPointer(context, typedInstance, 2, i32Type) });

        return context.pass(typedInstance);
    }
}

export function emitArrayFieldPointer(
    context: LLVMCodeGenContext,
    instance: LLVMIRValue,
    index: number,
    fieldType: LLVMIRType,
): LLVMIRValue
{
    return emitFieldPointer(context, instance, index, fieldType);
}

export function castArrayValue(
    context: LLVMCodeGenContext,
    value: LLVMIRValue,
    toType: LLVMIRType,
): LLVMIRValue
{
    return emitCast(context, value, toType);
}

export function emitArrayPush(
    context: LLVMCodeGenContext,
    instance: LLVMIRValue,
    values: LLVMIRValue[],
    elementType?: LLVMIRType,
): LLVMIRValue
{
    const dataField = emitFieldPointer(context, instance, 0, bytePointer);
    const lengthField = emitFieldPointer(context, instance, 1, i32Type);
    let dataName = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'load',
        result: dataName,
        type: bytePointer,
        ptr: dataField,
    });
    let data: LLVMIRValue = { kind: 'ssa', name: dataName, type: bytePointer };
    let lengthName = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'load',
        result: lengthName,
        type: i32Type,
        ptr: lengthField,
    });
    let length: LLVMIRValue = { kind: 'ssa', name: lengthName, type: i32Type };

    ensureRuntimeFunction(context, 'realloc', bytePointer, [bytePointer, i32Type]);
    for (const rawValue of values)
    {
        const value = elementType ? coerceElement(context, rawValue, elementType) : rawValue;
        const nextLengthName = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'binop',
            op: 'add',
            result: nextLengthName,
            type: i32Type,
            left: length,
            right: { kind: 'const-int', value: 1, type: i32Type },
        });
        const nextLength: LLVMIRValue = { kind: 'ssa', name: nextLengthName, type: i32Type };
        const elementSize = sizeOfElement(value.type);
        const allocationSizeName = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'binop',
            op: 'mul',
            result: allocationSizeName,
            type: i32Type,
            left: nextLength,
            right: { kind: 'const-int', value: elementSize, type: i32Type },
        });
        const resizedData = emitCall(context, 'realloc', bytePointer, [
            data,
            { kind: 'ssa', name: allocationSizeName, type: i32Type },
        ]);
        storeElement(context, resizedData, length, value);
        context.currentBlock!.instructions.push({ kind: 'store', value: resizedData, ptr: dataField });
        context.currentBlock!.instructions.push({ kind: 'store', value: nextLength, ptr: lengthField });
        // the block now holds exactly what the array holds: the room `push` of the runtime remembered is gone
        context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: 0, type: i32Type }, ptr: emitFieldPointer(context, instance, 3, i32Type) });
        data = resizedData;
        length = nextLength;
    }

    return length;
}

/** `dest.push(...source)`: appends every element of the array `source` to `dest` (inline loop) */
export function emitAppendAll(context: LLVMCodeGenContext, destination: LLVMIRValue, source: LLVMIRValue, elementType: LLVMIRType): void
{
    // an `i32[]` holds its elements raw: `values()` hands them out as an array
    if (source.type.kind === 'ptr' && isTypedArrayStruct(source.type.to))
        source = callTypedArray(context, source.type.to, 'values', arrayPointerType(), { name: 'this', type: source.type }, source);
    const instructions = () => context.currentBlock!.instructions;
    const ssa = (type: LLVMIRType): { name: string; value: LLVMIRValue } => { const name = context.nextSSA(); return { name, value: { kind: 'ssa', name, type } }; };
    const lengthField = emitArrayFieldPointer(context, source, 1, i32Type);
    const length = ssa(i32Type);
    instructions().push({ kind: 'load', result: length.name, type: i32Type, ptr: lengthField });
    const dataField = emitArrayFieldPointer(context, source, 0, bytePointer);
    const dataRaw = ssa(bytePointer);
    instructions().push({ kind: 'load', result: dataRaw.name, type: bytePointer, ptr: dataField });
    const indexSlot = ssa({ kind: 'ptr', to: i32Type });
    instructions().push({ kind: 'alloca', result: indexSlot.name, type: i32Type });
    instructions().push({ kind: 'store', value: { kind: 'const-int', value: 0, type: i32Type }, ptr: indexSlot.value });
    const condLabel = context.nextLabel('spread_cond'), bodyLabel = context.nextLabel('spread_body'), endLabel = context.nextLabel('spread_end');
    instructions().push({ kind: 'br', label: condLabel }, { kind: 'label', text: condLabel });
    const index = ssa(i32Type);
    instructions().push({ kind: 'load', result: index.name, type: i32Type, ptr: indexSlot.value });
    const inRange = ssa(i1Type);
    instructions().push({ kind: 'icmp', result: inRange.name, type: i32Type, cond: 'slt', left: index.value, right: length.value });
    instructions().push({ kind: 'condbr', condition: inRange.value, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });
    const element = loadElement(context, dataRaw.value, index.value, elementType);
    emitArrayPush(context, destination, [element], elementType);
    const next = ssa(i32Type);
    instructions().push({ kind: 'binop', op: 'add', result: next.name, type: i32Type, left: index.value, right: { kind: 'const-int', value: 1, type: i32Type } });
    instructions().push({ kind: 'store', value: next.value, ptr: indexSlot.value }, { kind: 'br', label: condLabel }, { kind: 'label', text: endLabel });
}


/** whether a struct is a `TypedArray<T>` (typed-array.tsn): fixed length, raw elements behind a `RawPointer<T>` in its `data` field */
export function isTypedArrayStruct(type: LLVMIRType): boolean
{
    return type.kind === 'struct' && /^%?class\.TypedArray(\$|$)/.test(String(type.name));
}

/** a call of the method `name` of the `TypedArray` copy `structType`, whose one argument (or receiver) is `argument` */
export function callTypedArray(context: LLVMCodeGenContext, structType: LLVMIRType, name: string, returnType: LLVMIRType, parameter: { name: string; type: LLVMIRType }, argument: LLVMIRValue): LLVMIRValue
{
    const callee = `${String((structType as { name?: string }).name).replace(/^%?class\./, '')}.${name}`;
    if (!context.module.functions.some(func => func.name === callee))
        context.module.functions.push({ kind: 'function', name: callee, returnType, parameters: [parameter], blocks: [], linkage: 'external' });
    const made = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call', result: made, type: returnType,
        func: { kind: 'var', name: callee, type: { kind: 'function', returnType, parameters: [parameter] } },
        args: [argument],
    });
    return { kind: 'ssa', name: made, type: returnType };
}

/** the `data` pointer of the `TypedArray<T>` `source`, typed as a pointer to its elements (`elementType`, what `T` lowers to) */
/** the function of the runtime (`typed-array.tsn`) called when an index of a `TypedArray` is outside `0 .. length - 1`: it ends the program */
const outOfRangeFunction = 'TypedArrayRange.outOfRange';

/**
 * Checks `index` against the `length` of the `TypedArray` `source` before it is read or written: outside `0 .. length - 1`
 * (a negative index included: it is compared as unsigned) nothing is accessed and the runtime's `outOfRange` ends the program.
 */
export function checkTypedArrayIndex(context: LLVMCodeGenContext, source: LLVMIRValue, structType: LLVMIRType, index: LLVMIRValue): void
{
    const instructions = () => context.currentBlock!.instructions;
    const lengthField = context.nextSSA();
    instructions().push({
        kind: 'gep', result: lengthField, type: structType, ptr: source,
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: context.getFieldIndex(structType as never, 'length'), type: i32Type }],
    });
    const length = context.nextSSA();
    instructions().push({ kind: 'load', result: length, type: { kind: 'u32' }, ptr: { kind: 'ssa', name: lengthField, type: { kind: 'ptr', to: { kind: 'u32' } } } });
    const lengthValue: LLVMIRValue = { kind: 'ssa', name: length, type: { kind: 'u32' } };
    // both as 64 bits: a `u32` index above 2^31 stays positive, a negative `i32` (from a `number`) becomes a huge unsigned one
    const wideIndex = index.type.kind === 'i64' ? index : cast(context, index.type.kind.startsWith('u') ? 'zext' : 'sext', index, { kind: 'i64' });
    const wideLength = cast(context, 'zext', lengthValue, { kind: 'i64' });
    const inRange = context.nextSSA();
    instructions().push({ kind: 'icmp', result: inRange, type: { kind: 'i64' }, cond: 'ult', left: wideIndex, right: wideLength });
    const fail = context.nextLabel('index_out_of_range'), pass = context.nextLabel('index_in_range');
    instructions().push({ kind: 'condbr', condition: { kind: 'ssa', name: inRange, type: i1Type }, thenLabel: pass, elseLabel: fail }, { kind: 'label', text: fail });
    const declaration = declareRuntimeFunction(context, outOfRangeFunction);
    if (!declaration)
        throw new Error(`Runtime function ${outOfRangeFunction} is not available`);
    // (the index as it was, sign included: a negative one is reported as such)
    const args: LLVMIRValue[] = [wideIndex, lengthValue];
    instructions().push({
        kind: 'call',
        func: { kind: 'var', name: `@${outOfRangeFunction}`, type: { kind: 'function', returnType: { kind: 'void' }, parameters: args.map((arg, i) => ({ name: `arg${i}`, type: arg.type })) } },
        args,
        type: { kind: 'void' },
    } as never);
    instructions().push({ kind: 'unreachable' }, { kind: 'label', text: pass });
}

/** the `data` of the `TypedArray` `source`, once `index` (when given; else the caller checks it) is checked against its `length` */
export function typedArrayData(context: LLVMCodeGenContext, source: LLVMIRValue, structType: LLVMIRType, elementType: LLVMIRType, index?: LLVMIRValue): LLVMIRValue
{
    if (index)
        checkTypedArrayIndex(context, source, structType, index);
    const dataType: LLVMIRType = { kind: 'ptr', to: elementType };
    const field = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result: field, type: structType, ptr: source,
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: context.getFieldIndex(structType as never, 'data'), type: i32Type }],
    });
    const data = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: data, type: dataType, ptr: { kind: 'ssa', name: field, type: { kind: 'ptr', to: dataType } } });
    return { kind: 'ssa', name: data, type: dataType };
}
