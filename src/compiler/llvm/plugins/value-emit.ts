import { boxStruct } from './value-types.js';
import { f64Type, i1Type, i8Type, type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';
import { coercePlain } from '../numeric-convert.js';
import { cast, isStringPointer, slotType } from './slots.js';
import { holdValue } from './structural-emit.js';
import { emitMemberNames } from './native-names-emit.js';
import { declareRuntimeFunction } from './runtime-declare.js';
import { boxTagOfStruct, nativeMembersOf } from '../../runtime-classes.js';
import { isBytePointer, isPointer } from '../../../llvm-adapter/llvm-ir-ast.js';
import { isRuntimeSource } from '../../../shared/source-root.js';

/**
 * `any` / `unknown` at runtime: a `JSValue` (`value.tsn`, class `Value`): the bits of the pointer are the value, it is
 * never dereferenced; the null pointer is `undefined`. Values are boxed where a typed value flows into an `any` / `unknown`
 * slot or an object property, and unboxed where one flows back. Only `value.tsn` knows the layout: these calls are inlined
 * by link time optimization (`-O`).
 */
export const valueStruct = { kind: 'struct' as const, name: 'class.Value', fields: new Map<string, LLVMIRType>() };
export const valuePointer: LLVMIRType = { kind: 'ptr', to: valueStruct };
const addressType: LLVMIRType = { kind: 'ptr', to: i8Type };

export function isValuePointer(type: LLVMIRType | undefined): boolean
{
    return type?.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.Value';
}

/** inside value.tsn itself `Value*` is the runtime class, not an `any` box: nothing is boxed or unboxed there */
export function dynamicMembersEnabled(context: LLVMCodeGenContext): boolean
{
    // the runtime itself knows what its values are
    const source = context.options.source;
    return !(source && isRuntimeSource(source));
}

export function boxingEnabled(context: LLVMCodeGenContext): boolean
{
    return !context.options.source?.endsWith('/ecmascript-base/value.tsn');
}

/** tags understood by `Value` (keep in sync with value.tsn) */
const TAG_STRING = 3;
const TAG_OBJECT = 4;
const TAG_FUNCTION = 5;
const TAG_OTHER = 6;
const TAG_ARRAY = 8;

function pointerTag(type: LLVMIRType): number
{
    if (type.kind === 'ptr' && type.to.kind === 'struct')
    {
        if (type.to.name === 'class.ECMAScriptString')
            return TAG_STRING;
        if (type.to.name === 'class.Closure')
            return TAG_FUNCTION;
        if (type.to.name.startsWith('class.ECMAScriptArray'))
            return TAG_ARRAY;
        // only a plain object has the property table the runtime can walk: an instance of a `native` class does not
        return type.to.name === 'class.JSObject' ? TAG_OBJECT : boxTagOfStruct(type.to.name) ?? TAG_OTHER;
    }
    return TAG_OTHER;
}

/** declares `%class.Value` in the module (any module that handles boxed values needs the type) */
export function ensureValueType(context: LLVMCodeGenContext): void
{
    if (!context.module.globals.some(global => global.name === valueStruct.name))
        context.module.globals.push({ kind: 'global', name: valueStruct.name, type: valueStruct });
}

/** a function whose signature mentions `Value*` (a plain generic's `T`) needs the type declared in this module */
export function declareValueTypeIfUsed(context: LLVMCodeGenContext, func: { returnType: LLVMIRType; parameters: { type: LLVMIRType }[] }): void
{
    if (isValuePointer(func.returnType) || func.parameters.some(parameter => isValuePointer(parameter.type)))
        ensureValueType(context);
}

export function callValueFunction(context: LLVMCodeGenContext, name: string, args: LLVMIRValue[], returnType: LLVMIRType): LLVMIRValue
{
    return callValue(context, name, args, returnType);
}

function callValue(context: LLVMCodeGenContext, name: string, args: LLVMIRValue[], returnType: LLVMIRType): LLVMIRValue
{
    return callBoxRuntime(context, `Value.${name}`, args, returnType);
}

/** a call of a function of the runtime behind `any` (`Value.x`, `AnyMembers.x`) */
export function callBoxRuntime(context: LLVMCodeGenContext, name: string, args: LLVMIRValue[], returnType: LLVMIRType): LLVMIRValue
{
    ensureValueType(context);
    const declaration = declareRuntimeFunction(context, name);
    if (!declaration)
        throw new Error(`Runtime function ${name} is not available`);
    // the compiled function knows the real struct type of its result
    const type = declaration.returnType.kind === 'void' ? returnType : declaration.returnType;
    const result = type.kind === 'void' ? undefined : context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call',
        ...(result ? { result } : {}),
        func: { kind: 'var', name: `@${name}`, type: { kind: 'function', returnType: type, parameters: args.map((arg, index) => ({ name: `arg${index}`, type: arg.type })) } },
        args,
        type,
    });
    return { kind: 'ssa', name: result ?? '', type };
}

/** the typed `value` as a `Value*` (`undefined` is the null pointer) */
export function boxValue(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue | undefined
{
    // before the pointer test: a `null` literal may already be typed as a box
    if ((value as { nullLiteral?: boolean }).nullLiteral)
        return callValue(context, 'fromNull', [], valuePointer);
    if (isValuePointer(value.type))
        return value;
    if (value.kind === 'const-null' || value.type.kind === 'void' || (value as { undefinedLiteral?: boolean }).undefinedLiteral)
        return { kind: 'const-null', type: valuePointer };
    if (value.type.kind === 'opaque')
        return undefined;
    // a struct held by value: a copy of it on the heap, boxed like a native object (C#'s boxing)
    if (value.type.kind === 'struct')
        return boxValue(context, cast(context, 'bitcast', boxStruct(context, value), { kind: 'ptr', to: value.type }));
    if (value.type.kind === 'i1')
        return callValue(context, 'fromBoolean', [value], valuePointer);
    // a slot (`T`, a property) holds a value already: a number or boolean boxed, an object as its bare pointer
    if (isBytePointer(value.type) && !(value as { arrayKinds?: number }).arrayKinds)
        return cast(context, 'bitcast', value, valuePointer);
    if (isPointer(value.type) || value.type.kind === 'cstring')
    {
        // the address of the thing, whatever it was seen as
        const raw = isBytePointer(value.type) ? { ...value, type: addressType } : cast(context, 'bitcast', value, addressType);
        // a typed array becoming `any`: say in its header what the slots hold
        const arrayKinds = (value as { arrayKinds?: number }).arrayKinds;
        if (arrayKinds)
            callValue(context, 'stampArray', [raw, { kind: 'const-float', value: arrayKinds, type: f64Type }], { kind: 'void' });
        const tag = pointerTag(value.type);
        const struct = value.type.kind === 'ptr' && value.type.to.kind === 'struct' && dynamicMembersEnabled(context) ? value.type.to.name : undefined;
        const names = tag === TAG_OTHER && struct ? emitMemberNames(context, struct) : undefined;
        const table = struct ? nativeMembersOf(struct) : undefined;
        if (table)
            return callBoxRuntime(context, 'NativeNames.wrapWith', [{ kind: 'const-float', value: tag, type: f64Type }, raw, names ?? { kind: 'const-null', type: addressType }, callBoxRuntime(context, table, [], addressType)], valuePointer);
        if (names)
            return callBoxRuntime(context, 'NativeNames.wrap', [raw, names], valuePointer);
        return callValue(context, 'fromPointer', [{ kind: 'const-float', value: tag, type: f64Type }, raw], valuePointer);
    }
    const number = coercePlain(value, f64Type, context);
    return number ? callValue(context, 'fromNumber', [number], valuePointer) : undefined;
}

/**
 * Plain JavaScript passing something else where a string is expected: converted at run time (`Value.toArgumentText`).
 * Undefined when there is nothing to convert: a typed module (the type check refused it), a string, a slot.
 */
export function textArgument(context: LLVMCodeGenContext, value: LLVMIRValue, parameter: LLVMIRType | undefined): LLVMIRValue | undefined
{
    if (!parameter || !isStringPointer(parameter) || isStringPointer(value.type) || !boxingEnabled(context)
        || !/\.[cm]?js$/.test(context.options.source ?? '') || isBytePointer(value.type) || value.type.kind === 'cstring')
        return undefined;
    const boxed = boxValue(context, value);
    return boxed ? callValue(context, 'toArgumentText', [boxed], parameter) : undefined;
}

/** a `Value*` as the typed LLVM value `target` (the static type was narrowed or cast; the tag is trusted) */
export function unboxValue(context: LLVMCodeGenContext, value: LLVMIRValue, target: LLVMIRType): LLVMIRValue | undefined
{
    if (!isValuePointer(value.type) || isValuePointer(target))
        return value;
    if (target.kind === 'i1')
        return callValue(context, 'truthy', [value], i1Type);
    // a slot holds the word of the value (a string stays tagged), only a wrapped native object is unwrapped
    if (target.kind === 'jsvalue')
        return callValue(context, 'toSlot', [value], slotType);
    if (isPointer(target) || target.kind === 'cstring')
    {
        // (an object type other than `string`: a string found there keeps its tag, see `fromSlot`)
        const asObject = target.kind === 'ptr' && target.to.kind === 'struct' && target.to.name !== 'class.ECMAScriptString';
        const asText = target.kind === 'ptr' && target.to.kind === 'struct' && target.to.name === 'class.ECMAScriptString';
        const plain = target.kind === 'ptr' && target.to.kind === 'struct' && target.to.name === 'class.JSObject';
        if (plain && dynamicMembersEnabled(context))
            return holdValue(context, value, target);
        const raw = callValue(context, plain ? 'toPlainObject' : asObject ? 'toObject' : asText ? 'toText' : target.kind === 'cstring' || isBytePointer(target) ? 'toCString' : 'toPointer', [value], slotType);
        return isBytePointer(target) ? raw : cast(context, 'bitcast', raw, target);
    }
    const number = callValue(context, target.kind === 'double' || target.kind === 'float' ? 'toDouble' : 'toNumber', [value], f64Type);
    return coercePlain(number, target, context);
}
