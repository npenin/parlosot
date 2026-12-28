import { i8Type, type LLVMIRModule, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { classKindOf } from '../../../runtime-classes.js';

/** Function values are closures `{ i8* fn, i8* env }` (see closure.ts). */
export const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };
/**
 * `{ header, fn, env, flags, takes, props }`. `props` is the lazily created property bag of the function OBJECT (`f.prototype = x`, see `JSObject.functionProps`). `flags` = 1 marks a METHOD closure (a method stored on a class prototype): its `env` slot is not used, a call through
 * an object property passes the receiver there instead (`callClosure` with a receiver), so one call site serves object-literal functions and methods.
 */
export const closureStruct = { kind: 'struct' as const, name: 'class.Closure', fields: new Map<string, LLVMIRType>([['header', { kind: 'i32' }], ['fn', bytePointer], ['env', bytePointer], ['flags', { kind: 'i32' }], ['takes', { kind: 'i32' }], ['props', bytePointer]]) };
/** bytes of a closure object */
export const closureSize: number = 40;
export const closurePointer: LLVMIRType = { kind: 'ptr', to: closureStruct };


const mentionsClosure = (type: LLVMIRType | undefined): boolean =>
    type?.kind === 'ptr' ? type.to.kind === 'struct' && type.to.name === closureStruct.name || mentionsClosure(type.to)
        : type?.kind === 'function' ? mentionsClosure(type.returnType) || type.parameters.some(parameter => mentionsClosure(parameter.type))
            : false;

/** a module whose functions only take or return function values (no lambda, no call through one) still needs the struct it points to */
export function declareClosureTypeIfReferenced(module: LLVMIRModule): void
{
    // a class naming the struct before anything defined it left an opaque placeholder, which would declare it twice (the
    // serializer declares what stays undefined)
    const placeholder = module.globals.findIndex(global => global.name === `%${closureStruct.name}`);
    if (placeholder >= 0)
        module.globals.splice(placeholder, 1);
    if (module.globals.some(global => global.name === closureStruct.name))
        return;
    // a struct with a function-valued field (`JSObject` holds the hooks of exotic objects) names the closure struct too
    const structMentionsClosure = (type: LLVMIRType | undefined): boolean => type?.kind === 'struct' && type.name !== closureStruct.name && [...type.fields.values()].some(mentionsClosure);
    if (module.globals.some(global => structMentionsClosure(global.type)))
        module.globals.push({ kind: 'global', name: closureStruct.name, type: closureStruct });
    else if (module.functions.some(func => mentionsClosure(func.returnType) || func.parameters.some(parameter => mentionsClosure(parameter.type))))
        module.globals.push({ kind: 'global', name: closureStruct.name, type: closureStruct });
}

/**
 * What a closure returns, kept in the upper bits of `flags` (`kind << 8`) so a call whose callee is only known at run time (`o[k](x)`) can box
 * the returned slot: 0 nothing, 1 boolean, 2 number, 3 string, 4 object, 5 function, 6 a native integer, 7 an `any` / `unknown` box, 8 an array,
 * 9 a native object without a tag, 10 and up one with a tag, 32 and up one of a class with members and no tag (the tags of `Value`, where they match).
 */
export const returnKindShift: number = 256;
export function returnKindOf(type: LLVMIRType): number
{
    switch (type.kind)
    {
        case 'void': return 0;
        case 'i1': return 1;
        case 'jsvalue': return 4;
        case 'ptr':
            if (type.to.kind === 'struct')
                return type.to.name === 'class.ECMAScriptString' ? 3 : type.to.name === 'class.Closure' ? 5 : type.to.name === 'class.Value' ? 7 : type.to.name.startsWith('class.ECMAScriptArray') ? 8
                    // anything else but a plain object is native, and gets wrapped (9: with no tag of its own)
                    : type.to.name === 'class.JSObject' ? 4 : classKindOf(type.to.name ?? '') ?? 9;
            return 4;
        case 'double': case 'float': return 2;
        default: return 6;
    }
}

/**
 * What a closure takes, 4 bits per parameter for the first 8: what a caller that does not know its type must hand it
 * (`AnyMembers.argument`). 0 anything, 1 boolean, 2 number, 3 string, 4 plain object, 5 function, 6 a native object, 8 an array.
 */
export function parameterKindsOf(parameters: readonly { type: LLVMIRType }[], rest: boolean): number
{
    let kinds = 0;
    let weight = 1;
    // (a rest parameter takes any number of anything)
    const checked = rest ? parameters.length - 1 : parameters.length;
    for (let i = 0; i < checked && i < 8; i++)
    {
        const kind = returnKindOf(parameters[i]!.type);
        const type = parameters[i]!.type;
        // native integers and raw pointers are not checked
        const takes = kind === 1 || kind === 2 ? kind
            : type.kind !== 'ptr' || type.to.kind !== 'struct' || kind === 7 ? 0
                : kind >= 9 ? 6 : kind;
        kinds += takes * weight;
        weight *= 16;
    }
    return kinds | 0;
}
