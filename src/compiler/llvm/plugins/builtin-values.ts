import { type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { builtinValueOf } from '../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';
import type { LLVMTypeInferenceContext } from '../emit-plugin.js';
import { getSemanticType, lowerSemanticType } from './type-inference/inferred-type.js';
import { callBoxRuntime, isValuePointer, valuePointer } from './value-emit.js';

/** the value standing for the built-in `name`: its factory is compiled when first named here */
export function emitBuiltinValue(context: LLVMCodeGenContext, name: string): LLVMIRValue
{
    return callBoxRuntime(context, builtinValueOf(name)!.factory, [], valuePointer);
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
