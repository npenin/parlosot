import type { LLVMCodeGenContext } from '../codeGenContext.js';
import type { LLVMIRType, LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';

/**
 * Value types (`struct`): a struct value is its LLVM struct itself, held by value (copied on load, store, call and return). Its fields are
 * reached through an address: the variable that holds it when the expression names one (a write then changes that variable), else a copy
 * made for the occasion (reading a field of a value a call returned).
 */
export function isStructValue(type: LLVMIRType | undefined): boolean
{
    return type?.kind === 'struct';
}

/** where the struct value `value` of `expression` is: its variable's slot, a field of a variable (`frame.at`, `a.b`), or a temporary copy */
export function structAddress(context: LLVMCodeGenContext, expression: unknown, value: LLVMIRValue): LLVMIRValue
{
    const type = value.type;
    const place = placeOf(context, expression, type);
    if (place)
        return place;
    const slot = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'alloca', result: slot, type });
    const address: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: type } };
    context.currentBlock!.instructions.push({ kind: 'store', value, ptr: address });
    return address;
}

/**
 * a struct value put where any value goes (a slot of an ECMAScript object or array, `any`): a copy of it on the heap, whose address is the
 * word (C#'s boxing). Reading it back (`unboxStruct`) copies it out again, so the box is never changed through a struct variable.
 */
export function boxStruct(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue
{
    const type = value.type;
    const pointerType: LLVMIRType = { kind: 'ptr', to: type };
    const sizePointer = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'gep', result: sizePointer, type, ptr: { kind: 'const-null', type: pointerType }, indices: [{ kind: 'const-int', value: 1, type: { kind: 'i32' } }] });
    const size = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'ptrtoint', result: size, value: { kind: 'ssa', name: sizePointer, type: pointerType }, toType: { kind: 'i32' } });
    const bytePointer: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
    if (!context.module.functions.some(func => func.name === 'calloc'))
        context.module.functions.push({ kind: 'function', name: 'calloc', returnType: bytePointer, parameters: [{ name: 'count', type: { kind: 'i32' } }, { name: 'size', type: { kind: 'i32' } }], blocks: [], linkage: 'external' });
    const raw = context.nextSSA();
    const args: LLVMIRValue[] = [{ kind: 'const-int', value: 1, type: { kind: 'i32' } }, { kind: 'ssa', name: size, type: { kind: 'i32' } }];
    context.currentBlock!.instructions.push({
        kind: 'call', result: raw, args, type: bytePointer,
        func: { kind: 'var', name: '@calloc', type: { kind: 'function', returnType: bytePointer, parameters: [{ name: 'count', type: { kind: 'i32' } }, { name: 'size', type: { kind: 'i32' } }] } },
    });
    const box = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result: box, value: { kind: 'ssa', name: raw, type: bytePointer }, toType: pointerType });
    context.currentBlock!.instructions.push({ kind: 'store', value, ptr: { kind: 'ssa', name: box, type: pointerType } });
    return { kind: 'ssa', name: raw, type: bytePointer };
}

/** the struct of type `type` a box (`boxStruct`) holds, copied out */
export function unboxStruct(context: LLVMCodeGenContext, word: LLVMIRValue, type: LLVMIRType): LLVMIRValue
{
    const pointerType: LLVMIRType = { kind: 'ptr', to: type };
    const box = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result: box, value: word, toType: pointerType });
    const value = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: value, type, ptr: { kind: 'ssa', name: box, type: pointerType } });
    return { kind: 'ssa', name: value, type };
}

/**
 * the address of what `expression` names, when it is a place: a variable holding a struct (its slot), or a field of a place or of an object a
 * variable or `this` holds (`frame.at`, `a.b.c`). Only names and field names: nothing is evaluated twice.
 */
function placeOf(context: LLVMCodeGenContext, expression: unknown, type: LLVMIRType): LLVMIRValue | undefined
{
    const node = expression as { type?: unknown; name?: unknown; source?: unknown; member?: { type?: unknown; value?: unknown } } | undefined;
    if (node?.type === ExpressionType.ParameterExpression && typeof node.name === 'string')
    {
        const variable = context.lookupVariable(node.name) as { ssa?: string; isParameter?: boolean; isGlobal?: boolean; isExternal?: boolean; type?: { kind?: string; native?: LLVMIRType } } | undefined;
        if (!variable?.ssa || variable.isExternal)
            return undefined;
        const held = variable.type?.kind === 'native' ? variable.type.native : undefined;
        // an object (a pointer to its struct): the object itself is the place its fields are in
        if (held?.kind === 'ptr' && held.to.kind === 'struct' && type.kind === 'ptr')
            return undefined;
        if (held?.kind !== 'struct' || variable.isParameter)
            return undefined;
        return variable.isGlobal
            ? context.variablePointer(node.name, held) as LLVMIRValue
            : { kind: 'ssa', name: variable.ssa, type: { kind: 'ptr', to: held } };
    }
    if (node?.type === ExpressionType.MemberExpression && node.member?.type === ExpressionType.ConstantExpression && typeof node.member.value === 'string')
    {
        const container = containerAddress(context, node.source);
        if (!container || container.type.kind !== 'ptr' || container.type.to.kind !== 'struct')
            return undefined;
        const field = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'gep', result: field, type: container.type.to, ptr: container,
            indices: [{ kind: 'const-int', value: 0, type: { kind: 'i32' } }, { kind: 'const-int', value: context.getFieldIndex(container.type.to as never, node.member.value), type: { kind: 'i32' } }],
        });
        return { kind: 'ssa', name: field, type: { kind: 'ptr', to: type } };
    }
    return undefined;
}

/** the address of the struct whose field is read: a place (`placeOf`), or the object a variable or `this` holds */
function containerAddress(context: LLVMCodeGenContext, expression: unknown): LLVMIRValue | undefined
{
    const node = expression as { type?: unknown; name?: unknown } | undefined;
    if (node?.type === ExpressionType.ParameterExpression && typeof node.name === 'string')
    {
        const variable = context.lookupVariable(node.name) as { ssa?: string; isParameter?: boolean; isGlobal?: boolean; isExternal?: boolean; type?: { kind?: string; native?: LLVMIRType } } | undefined;
        const held = variable?.type?.kind === 'native' ? variable.type.native : undefined;
        if (!variable?.ssa || variable.isExternal || !held)
            return undefined;
        if (held.kind === 'struct')
            return placeOf(context, expression, held);
        // an object: its pointer, the variable's value (a parameter, `this` included, is that value itself)
        // (a native object: an ECMAScript object keeps its fields in slots, a struct there is a boxed copy)
        if (held.kind === 'ptr' && held.to.kind === 'struct' && held.to.name !== 'class.JSObject' && !variable.isGlobal)
        {
            if (variable.isParameter)
                return { kind: 'ssa', name: variable.ssa, type: held };
            const loaded = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'load', result: loaded, type: held, ptr: { kind: 'ssa', name: variable.ssa, type: { kind: 'ptr', to: held } } });
            return { kind: 'ssa', name: loaded, type: held };
        }
        return undefined;
    }
    // (a field of a field of a field, `a.b.c.x = 1`, is not a place yet: the write goes to a copy)
    return undefined;
}
