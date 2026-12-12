import type { LLVMCodeGenContext } from '../codeGenContext.js';
import type { LLVMIRType, LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';

/** whether a value of this type is a block of memory C can be given: a typed array (`TypedArray<T>`) or an `ArrayBuffer` */
export function isBufferType(type: LLVMIRType): boolean
{
    return type.kind === 'ptr' && type.to.kind === 'struct' && /^%?class\.(TypedArray(\$|$)|ArrayBuffer$)/.test(String(type.to.name));
}

/** where the bytes of the buffer `value` are (`address()` of its class), for a C function; undefined when `value` is not a buffer */
export function bufferAddress(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue | undefined
{
    const type = value.type;
    if (!isBufferType(type) || type.kind !== 'ptr' || type.to.kind !== 'struct')
        return undefined;
    const method = `${String(type.to.name).replace(/^%?class\./, '')}.address`;
    const bytePointer: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
    const parameters = [{ name: 'this', type }];
    if (!context.module.functions.some(func => func.name === method))
        context.module.functions.push({ kind: 'function', name: method, returnType: bytePointer, parameters, blocks: [], linkage: 'external' });
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'call', result, args: [value], type: bytePointer, func: { kind: 'var', name: method, type: { kind: 'function', returnType: bytePointer, parameters } } });
    return { kind: 'ssa', name: result, type: bytePointer };
}
