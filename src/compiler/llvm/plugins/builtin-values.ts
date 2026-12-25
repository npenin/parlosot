import { type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { builtinValueOf } from '../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';
import type { LLVMTypeInferenceContext } from '../emit-plugin.js';
import { getSemanticType, lowerSemanticType } from './type-inference/inferred-type.js';
import { emitKey } from './statements/plain-class.js';
import { callBoxRuntime, isValuePointer, valuePointer } from './value-emit.js';

/** the value standing for the built-in `name`: its factory is compiled when first named here. `node`, the name where it is taken as a value, says whether its `prototype` may be read from it */
export function emitBuiltinValue(context: LLVMCodeGenContext, name: string, node?: object): LLVMIRValue
{
    if ((node as { aliasedPrototype?: boolean } | undefined)?.aliasedPrototype)
        callBoxRuntime(context, builtinValueOf(name)!.prototype!, [], valuePointer);
    return callBoxRuntime(context, builtinValueOf(name)!.factory, [], valuePointer);
}

/** what a marked member read gives: the prototype object of a built-in, or the member its value has, where `any` is expected of it */
export function emitBuiltinMember(context: LLVMCodeGenContext, node: object): LLVMIRValue | undefined
{
    const marks = node as { builtinMember?: string; builtinPrototype?: string; member: { value?: unknown } };
    if (!builtinMemberTypeOf(context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined, node))
        return undefined;
    if (marks.builtinPrototype)
        return callBoxRuntime(context, builtinValueOf(marks.builtinPrototype)!.prototype!, [], valuePointer);
    return callBoxRuntime(context, 'AnyMembers.read', [emitBuiltinValue(context, marks.builtinMember!), emitKey(context, marks.member.value as string)], valuePointer);
}

/** the boxed type of a marked member read, `undefined` when it is read like any other */
export function builtinMemberTypeOf(typeContext: LLVMTypeInferenceContext | undefined, node: object): LLVMIRType | undefined
{
    const marks = node as { builtinMember?: string; builtinPrototype?: string };
    return marks.builtinMember || marks.builtinPrototype ? boxedTypeOf(typeContext, node) : undefined;
}

/** the type the built-in named by `node` is read with when its value is wanted */
export function builtinNameTypeOf(typeContext: LLVMTypeInferenceContext | undefined, node: object): LLVMIRType | undefined
{
    if (!(node as { builtinValue?: string }).builtinValue || !typeContext)
        return undefined;
    // (inference reads only the first element of an array literal: a later name with no global type has none at all)
    const boxed = boxedTypeOf(typeContext, node);
    if (boxed)
        return boxed;
    if (getSemanticType(typeContext, node as never))
        return undefined;
    return valuePointer;
}

/** the boxed type `node` was given (`any`), if that is what is expected of it */
export function boxedTypeOf(typeContext: LLVMTypeInferenceContext | undefined, node: object): LLVMIRType | undefined
{
    const lowered = typeContext ? lowerSemanticType(getSemanticType(typeContext, node as never), typeContext) : undefined;
    return lowered?.kind === 'native' && isValuePointer(lowered.native) ? lowered.native : undefined;
}
