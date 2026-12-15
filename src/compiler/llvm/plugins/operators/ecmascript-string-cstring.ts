import { boxingEnabled, isValuePointer, unboxValue } from '../value-emit.js';
import { i32Type, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

const bytePointerType: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
function isLLVMIRValue(value: unknown): value is LLVMIRValue
{
    if (typeof value !== 'object' || value === null || !('kind' in value))
        return false;
    switch (value.kind)
    {
        case 'const-int':
        case 'const-float':
        case 'const-bool':
        case 'const-null':
        case 'var':
        case 'ssa':
            return true;
        default:
            return false;
    }
}

function emitExternalCall(
    context: LLVMCodeGenContext,
    name: string,
    returnType: LLVMIRType,
    args: LLVMIRValue[],
): LLVMIRValue
{
    const parameters = args.map((arg, index) => ({ name: `arg${index}`, type: arg.type }));
    if (!context.module.functions.some(func => func.name === name))
    {
        context.module.functions.push({
            kind: 'function',
            name,
            returnType,
            parameters,
            blocks: [],
            linkage: 'external',
        });
    }

    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call',
        result,
        func: {
            kind: 'var',
            name: `@${name}`,
            type: { kind: 'function', returnType, parameters },
        },
        args,
        type: returnType,
    });
    return { kind: 'ssa', name: result, type: returnType };
}
export function emitECMAScriptStringToCString(
    value: unknown,
    context: LLVMCodeGenContext,
    isVariableReference: boolean,
    /** what gives the NUL-terminated bytes of `data` / `length` instead of a new copy (property names: `JSObject.keyCopy`) */
    copy?: (data: LLVMIRValue, length: LLVMIRValue) => LLVMIRValue,
): LLVMIRValue | { error: string }
{
    const unexpectedType = { error: 'The ECMAScriptString-to-cstring conversion received an unexpected LLVM value type' };

    // an `any` / `unknown` box reaching a string slot (`puts(x)` after `typeof x === 'string'`): unbox it first
    if (isLLVMIRValue(value) && boxingEnabled(context) && isValuePointer(value.type) && value.kind === 'ssa')
        value = unboxValue(context, value, { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } }) ?? value;

    if (!isLLVMIRValue(value) || (value.kind !== 'ssa' && value.kind !== 'var'))
        return unexpectedType;

    const stringPointerType = value.type;
    if (stringPointerType.kind !== 'ptr' || stringPointerType.to.kind !== 'struct')
        return unexpectedType;

    // Use the real struct type instead of rebuilding a partial copy of it
    const stringStructType = stringPointerType.to;
    const structName = stringStructType.name;
    if (structName !== 'class.ECMAScriptString' && structName !== '%class.ECMAScriptString' && structName !== 'ECMAScriptString')
        return unexpectedType;

    // A 'var' is a stack slot holding the string pointer and must be loaded;
    // an 'ssa' value already is the string pointer. A mismatch would silently
    // produce a GEP on the wrong pointer level, so refuse it.
    if (isVariableReference !== (value.kind === 'var'))
    {
        return { error: 'The ECMAScriptString-to-cstring conversion received a value whose kind does not match isVariableReference' };
    }

    const dataIndex = context.getFieldIndex(stringStructType, 'data');
    const lengthIndex = context.getFieldIndex(stringStructType, 'byteLength');
    if (dataIndex < 0 || lengthIndex < 0)
    {
        return { error: 'Unable to locate the ECMAScriptString data fields for cstring conversion' };
    }

    const instructions = context.currentBlock!.instructions;

    let instance: LLVMIRValue = value;
    if (value.kind === 'var')
    {
        const loadedString = context.nextSSA();
        instructions.push({
            kind: 'load',
            result: loadedString,
            type: stringPointerType,
            ptr: { kind: 'ssa', name: value.name, type: { kind: 'ptr', to: stringPointerType } },
        });
        instance = { kind: 'ssa', name: loadedString, type: stringPointerType };
    }

    // TODO: null-check `instance` once the codegen can emit a trap/branch here
    const dataField = context.nextSSA();
    const lengthField = context.nextSSA();
    for (const [result, index] of [[dataField, dataIndex], [lengthField, lengthIndex]] as const)
        instructions.push({
            kind: 'gep',
            result,
            type: stringStructType,
            ptr: instance,
            indices: [
                { kind: 'const-int', value: 0, type: i32Type },
                { kind: 'const-int', value: index, type: i32Type },
            ],
        });

    const sourceData = context.nextSSA();
    const byteLength = context.nextSSA();
    instructions.push(
        {
            kind: 'load',
            result: sourceData,
            type: bytePointerType,
            ptr: { kind: 'ssa', name: dataField, type: { kind: 'ptr', to: bytePointerType } },
        },
        {
            kind: 'load',
            result: byteLength,
            type: i32Type,
            ptr: { kind: 'ssa', name: lengthField, type: { kind: 'ptr', to: i32Type } },
        },
    );

    if (copy)
        return { ...copy({ kind: 'ssa', name: sourceData, type: bytePointerType }, { kind: 'ssa', name: byteLength, type: i32Type }), type: { kind: 'cstring' } };

    // The libc table (StandardLibraries) and every other emitter pass sizes as i32, so stay
    // consistent: mixing i32 and i64 calls to the same libc function gives invalid IR.
    const allocationLength = context.nextSSA();
    instructions.push({
        kind: 'binop',
        op: 'add',
        result: allocationLength,
        type: i32Type,
        left: { kind: 'ssa', name: byteLength, type: i32Type },
        right: { kind: 'const-int', value: 1, type: i32Type },
    });

    // TODO: null-check the calloc result
    const allocated = emitExternalCall(context, 'calloc', bytePointerType, [
        { kind: 'ssa', name: allocationLength, type: i32Type },
        { kind: 'const-int', value: 1, type: i32Type },
    ]);
    emitExternalCall(context, 'memcpy', bytePointerType, [
        allocated,
        { kind: 'ssa', name: sourceData, type: bytePointerType },
        { kind: 'ssa', name: byteLength, type: i32Type },
    ]);

    // TODO: the copy is never freed; the caller should free it after puts
    return { ...allocated, type: { kind: 'cstring' } };
}

/** `"text"` as a `cstring`: the bytes and a NUL, in a private constant of the module (no allocation, no runtime string) */
export function emitCStringLiteral(context: LLVMCodeGenContext, text: string): LLVMIRValue
{
    const arrayType: LLVMIRType = { kind: 'array', elementType: { kind: 'i8' }, count: Buffer.byteLength(text, 'utf8') + 1 };
    const name = context.nextLabel('cstring');
    context.module.globals.push({
        kind: 'global', name, type: arrayType, isConst: true, linkage: 'internal',
        value: { kind: 'const-string', value: `${text}\0`, type: arrayType },
    });
    const first = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result: first, type: arrayType,
        ptr: { kind: 'var', name: `@${name}`, type: { kind: 'ptr', to: arrayType } },
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: 0, type: i32Type }],
    });
    return { kind: 'ssa', name: first, type: { kind: 'cstring' } };
}
