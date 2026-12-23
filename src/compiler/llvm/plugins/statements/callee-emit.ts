import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LLVMIRType, LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { callBoxRuntime, dynamicMembersEnabled } from '../value-emit.js';
import { slotType } from '../slots.js';
import { isUndescribed } from '../structural-emit.js';
import { bytePointer, closurePointer } from './closure-types.js';
import { asPointer, emitKey, readProperty } from './plain-class.js';

/** the function `object.name` holds, to call it: anything else is a `TypeError` at run time (`ForeignMembers.callee`), not a call through nothing */
export function readCallee(context: LLVMCodeGenContext, object: LLVMIRValue, name: string): LLVMIRValue
{
    if (!dynamicMembersEnabled(context))
        return readProperty(context, object, name, closurePointer);
    const held = readProperty(context, object, name, slotType);
    return asPointer(context, callBoxRuntime(context, 'ForeignMembers.callee', [held, emitKey(context, name)], bytePointer), closurePointer);
}

/**
 * Whether a method takes or returns a native object. What implements it may be a member of a wrapped value (`{ has(m: Map<..>): boolean }` held by
 * a `Set`), which takes and gives values, not the bare pointers a compiled function does.
 */
export function mentionsUndescribed(context: LLVMCodeGenContext, returnType: LLVMIRType, parameters: { type?: LLVMIRType | undefined }[]): boolean
{
    return dynamicMembersEnabled(context) && (isUndescribed(returnType) || parameters.some(parameter => isUndescribed(parameter.type)));
}
