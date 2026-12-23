import type { HeldStructurally } from '../../semantic/plugins/type-inference/_structural.js';
import type { LLVMIRType, LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';
import { arrayStructName, boxTagOfStruct, templateOf } from '../../runtime-classes.js';
import { isStructuralClass } from '../../structural-classes.js';
import { boxValue, callBoxRuntime, dynamicMembersEnabled } from './value-emit.js';
import { cast, isStringPointer } from './slots.js';

/**
 * An object type is a `JSObject` pointer. A native value has no property table: where it is stored as such a type it becomes what the runtime
 * can tell apart from one (structural.tsn): a `Map` its wrapper, a string its tagged pointer. A class whose members the runtime does not know
 * by name is refused.
 */
const bytes: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
const objectPointer: LLVMIRType = { kind: 'ptr', to: { kind: 'struct', name: 'class.JSObject', fields: new Map() } };

const structNameOf = (type: LLVMIRType): string | undefined => type.kind === 'ptr' && type.to.kind === 'struct' ? String(type.to.name) : undefined;

/** what is an object already, or says what it is */
const describesItself = new Set(['class.JSObject', 'class.Value', 'class.Closure']);

/** the value `node` emitted, as the object type it is stored as holds it; a message when that type cannot hold it */
export function heldStructurally(context: LLVMCodeGenContext, value: LLVMIRValue, node: unknown): LLVMIRValue | { refused: string }
{
    const target = (node as HeldStructurally).heldAs;
    const struct = structNameOf(value.type);
    // (a number or a boolean is no pointer at all; `undefined` may be written as an integer)
    const literal = value as { undefinedLiteral?: boolean; nullLiteral?: boolean };
    if (target && /^([iuf]\d+|double|float)$/.test(value.type.kind) && !literal.undefinedLiteral && !literal.nullLiteral && dynamicMembersEnabled(context))
        return { refused: `A primitive value cannot be used as '${target}': it has no members at run time` };
    if (!target || !struct || value.kind === 'const-null' || describesItself.has(struct) || !dynamicMembersEnabled(context))
        return value;
    const isArray = struct.startsWith(arrayStructName());
    if (!isStringPointer(value.type) && !isArray && !isStructuralClass(struct))
        return { refused: `An instance of the native class '${templateOf(struct.replace(/^class\./, ''))}' cannot be used as '${target}': its members are not known at run time. Declare the class itself instead` };
    const boxed = boxValue(context, value);
    return boxed ? holdValue(context, boxed, objectPointer) : value;
}

/** whether `type` is what an object type is stored as */
export function isObjectPointer(type: LLVMIRType): boolean
{
    return structNameOf(type) === 'class.JSObject';
}

/** whether a value of `type` goes into a slot without saying what it is: a native object, which only its wrapper describes */
export function isUndescribed(type: LLVMIRType | undefined): boolean
{
    const struct = type && structNameOf(type);
    return !!struct && !describesItself.has(struct) && !struct.startsWith(arrayStructName()) && !isStringPointer(type);
}

/** a tagged value read as the object type `target` */
export function holdValue(context: LLVMCodeGenContext, boxed: LLVMIRValue, target: LLVMIRType): LLVMIRValue
{
    return cast(context, 'bitcast', callBoxRuntime(context, 'Structural.hold', [boxed], bytes), target);
}

/** what an object type holds, cast or narrowed to the native class `target`: out of its wrapper; undefined for any other pair of types */
export function releaseHeld(context: LLVMCodeGenContext, held: LLVMIRValue, target: LLVMIRType): LLVMIRValue | undefined
{
    const tag = boxTagOfStruct(structNameOf(target) ?? '');
    if (tag === undefined || !isObjectPointer(held.type) || !dynamicMembersEnabled(context))
        return undefined;
    const number: LLVMIRValue = { kind: 'const-float', value: tag, type: { kind: 'double' } };
    return cast(context, 'bitcast', callBoxRuntime(context, 'Structural.release', [cast(context, 'bitcast', held, bytes), number], bytes), target);
}
