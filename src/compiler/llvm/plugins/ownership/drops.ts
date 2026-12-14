/**
 * Releases the locals the ownership analysis marked (`ownershipDrop`). Without the ownership extension nothing is
 * marked and none of this emits anything.
 */
import { i1Type, i32Type, i8Type, isValue, llvmVoidType, type LLVMIRBasicBlock, type LLVMIRFunction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import type { LocatedASTNode } from '../../../../shared/extensions.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LLVMEmitPlugin } from '../../emit-plugin.js';
import { call, jsObjectStruct, readProperty } from '../statements/plain-class.js';
import { castArrayValue, emitCall, ensureArrayType, ensureRuntimeFunction } from '../parser/array-emit.js';

const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };

/** a local to release when its scope is left; `glue`: the destructible class whose destructor does it */
export type DropEntry = { name: string, glue?: string };

/** calls `name(value)`, which returns nothing */
function emitDestroyCall(context: LLVMCodeGenContext, name: string, value: LLVMIRValue): void
{
    ensureRuntimeFunction(context, name, llvmVoidType, [value.type]);
    context.currentBlock!.instructions.push({
        kind: 'call',
        func: { kind: 'var', name: `@${name}`, type: { kind: 'function', returnType: llvmVoidType, parameters: [{ name: 'ptr', type: value.type }] } },
        args: [value],
        type: llvmVoidType,
    });
}

/** `T.__drop` or `T.__clone`; for the owning array `T[]`, `T$array.__drop` */
function glueName(glue: string, member: '__drop' | '__clone' = '__drop'): string
{
    return glue.endsWith('[]') ? `${glue.slice(0, glue.length - 2)}$array.${member}` : `${glue}.${member}`;
}

/** `free(value)`; a moved-out local holds null, which `free` ignores. A destructible class has its own destructor. */
export function emitFree(context: LLVMCodeGenContext, value: LLVMIRValue, glue?: string): void
{
    if (glue)
    {
        emitDestroyCall(context, glueName(glue), value);
        return;
    }
    const raw = castArrayValue(context, value, bytePointer);
    ensureRuntimeFunction(context, 'free', llvmVoidType, [bytePointer]);
    context.currentBlock!.instructions.push({
        kind: 'call',
        func: { kind: 'var', name: '@free', type: { kind: 'function', returnType: llvmVoidType, parameters: [{ name: 'ptr', type: bytePointer }] } },
        args: [raw],
        type: llvmVoidType,
    });
}

export function releaseLocal(context: LLVMCodeGenContext, walker: LLVMEmitPlugin, name: string, loc: unknown, glue?: string): void
{
    const value = walker.emit(Object.assign(new ParameterExpression(name), { loc }) as unknown as LocatedASTNode, context, walker);
    if (!value.success || !isValue(value.output))
        context.reportRecoverableError(`Cannot release '${name}'`);
    else
        emitFree(context, value.output, glue);
}

/** Frees the live owned locals of the scopes from `depth` inwards, in reverse declaration order. */
export function emitDrops(context: LLVMCodeGenContext, walker: LLVMEmitPlugin, depth: number, loc: unknown): void
{
    for (let scope = context.dropScopes.length - 1; scope >= depth; scope--)
    {
        const locals = context.dropScopes[scope]!;
        for (let i = locals.length - 1; i >= 0; i--)
            releaseLocal(context, walker, locals[i]!.name, loc, locals[i]!.glue);
    }
}

/** the entry of a scope's drop list for a declaration or parameter the analysis marked */
export function dropEntry(node: unknown): DropEntry | undefined
{
    const { ownershipDrop, name } = node as { ownershipDrop?: boolean | string, name: string };
    return ownershipDrop ? { name, ...(typeof ownershipDrop === 'string' ? { glue: ownershipDrop } : {}) } : undefined;
}

/** A new instance with the same bits as `source` (a value of a `copy` class) */
function emitCopy(context: LLVMCodeGenContext, source: LLVMIRValue & { type: { kind: 'ptr', to: LLVMIRType } }): LLVMIRValue
{
    const structType = source.type.to;
    const sizePointer = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'gep', result: sizePointer, type: structType, ptr: { kind: 'const-null', type: source.type }, indices: [{ kind: 'const-int', value: 1, type: i32Type }] });
    const size = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'ptrtoint', result: size, value: { kind: 'ssa', name: sizePointer, type: source.type }, toType: i32Type });
    const raw = emitCall(context, 'calloc', bytePointer, [{ kind: 'const-int', value: 1, type: i32Type }, { kind: 'ssa', name: size, type: i32Type }]);
    const copy = castArrayValue(context, raw, source.type);
    const contents = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: contents, type: structType, ptr: source as never });
    context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'ssa', name: contents, type: structType }, ptr: copy as never });
    return copy;
}

/** how `clone x` makes the new instance: the class's `__clone`, its `clone()`, or a copy of the bits */
export type CloneMark = { className: string, how: 'glue' | 'method' | 'shallow' };

export function emitClone(context: LLVMCodeGenContext, source: LLVMIRValue, { className, how }: CloneMark): LLVMIRValue
{
    if (how === 'shallow')
        return emitCopy(context, source as never);
    return emitCall(context, how === 'glue' ? glueName(className, '__clone') : `${className}.clone`, source.type, [source]);
}

/** What the analysis asked for on a use of local `name`, whose value `value` was just loaded */
export function emitOwnershipUse(context: LLVMCodeGenContext, use: 'move' | 'copy' | 'drop', name: string, value: LLVMIRValue, glue?: string): LLVMIRValue
{
    if (use === 'copy')
        return emitCopy(context, value as never);
    if (use === 'drop')
        emitFree(context, value, glue);
    // the slot no longer owns anything: this is the drop flag of a conditionally moved local
    context.currentBlock!.instructions.push({
        kind: 'store',
        value: { kind: 'const-null', type: value.type },
        ptr: { kind: 'ssa', name: context.getVariableSSA(name)!, type: { kind: 'ptr', to: value.type } },
    });
    return value;
}

/**
 * Opens the drop scope of the parameters a function destroys. They need a slot, which `declareParameter` gives to the
 * names it is told are assigned.
 */
export function enterParameterDrops(context: LLVMCodeGenContext, parameters: unknown[], assigned: Set<string>): void
{
    const drops = parameters.map(dropEntry).filter((entry): entry is DropEntry => !!entry);
    for (const entry of drops)
        assigned.add(entry.name);
    context.dropScopes.push(drops);
}

/** Closes it, releasing what is left when the body falls off its end. */
export function leaveParameterDrops(context: LLVMCodeGenContext, walker: LLVMEmitPlugin, loc: unknown): void
{
    const last = context.currentBlock!.instructions.at(-1)?.kind;
    if (context.dropScopes.at(-1)!.length && last !== 'ret' && last !== 'unreachable')
        emitDrops(context, walker, context.dropScopes.length - 1, loc);
    context.dropScopes.pop();
}

/**
 * Writes `C.__drop(this)` for a destructible class: nothing for null, else the user's `drop()`, then the owned fields in
 * reverse declaration order, then `free` (`JSObject.release` for a plain class).
 */
export function emitDestructor(context: LLVMCodeGenContext, declaration: unknown, thisStruct: LLVMIRType): void
{
    const { name: className, ownershipDestroy, properties } = declaration as {
        name: string,
        ownershipDestroy?: { drop: boolean, fields: { name: string, className: string }[], clone?: 'method' | 'fields', array?: boolean },
        properties: { name: string, static?: boolean, type: { native: LLVMIRType } }[],
    };
    if (!ownershipDestroy)
        return;

    const name = `${className}.__drop`;
    const thisType: LLVMIRType = { kind: 'ptr', to: thisStruct };
    const self: LLVMIRValue = { kind: 'ssa', name: 'this', type: thisType };
    const live = context.nextLabel('drop.live');
    const done = context.nextLabel('drop.done');
    const isNull = context.nextSSA();
    const block: LLVMIRBasicBlock = {
        kind: 'block',
        label: context.nextLabel('drop.entry'),
        instructions: [
            { kind: 'icmp', result: isNull, type: thisType, cond: 'eq', left: self, right: { kind: 'const-null', type: thisType } },
            { kind: 'condbr', condition: { kind: 'ssa', name: isNull, type: i1Type }, thenLabel: done, elseLabel: live },
            { kind: 'label', text: live },
        ],
    };

    // a call emitted before this definition left a `declare`: replace it
    const declared = context.module.functions.findIndex(existing => existing.name === name && existing.blocks.length === 0);
    if (declared >= 0)
        context.module.functions.splice(declared, 1);
    context.module.functions.push({ kind: 'function', name, returnType: llvmVoidType, parameters: [{ name: 'this', type: thisType }], blocks: [block] });

    const outerBlock = context.currentBlock;
    context.currentBlock = block;
    if (ownershipDestroy.drop)
        emitDestroyCall(context, `${className}.drop`, self);
    const fields = properties.filter(property => !property.static);
    const plain = thisStruct === jsObjectStruct;
    for (const field of [...ownershipDestroy.fields].reverse())
    {
        if (plain)
        {
            // an unset property reads as null, which the destructor ignores
            emitDestroyCall(context, glueName(field.className), readProperty(context, self, field.name, fields.find(property => property.name === field.name)!.type.native));
            continue;
        }
        const index = fields.findIndex(property => property.name === field.name);
        const fieldType = fields[index]!.type.native;
        const pointer = context.nextSSA();
        block.instructions.push({ kind: 'gep', result: pointer, type: thisStruct, ptr: self, indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: index, type: i32Type }] });
        const value = context.nextSSA();
        block.instructions.push({ kind: 'load', result: value, type: fieldType, ptr: { kind: 'ssa', name: pointer, type: { kind: 'ptr', to: fieldType } } });
        emitDestroyCall(context, glueName(field.className), { kind: 'ssa', name: value, type: fieldType });
    }
    // the property tables and the object; the prototype belongs to the program
    if (plain)
        call(context, 'JSObject.release', [self]);
    else
        emitFree(context, self);
    block.instructions.push({ kind: 'br', label: done }, { kind: 'label', text: done }, { kind: 'ret' });
    context.currentBlock = outerBlock;

    if (ownershipDestroy.array)
        emitArrayDestructor(context, className, thisType);
    if (ownershipDestroy.array && ownershipDestroy.clone)
        emitArrayCloner(context, className, thisType);
    if (ownershipDestroy.clone)
        emitCloner(context, className, ownershipDestroy.clone, ownershipDestroy.fields, fields, thisStruct);
}

/**
 * The function `C$array.__drop` or `C$array.__clone`: `this` is the array; `write` gets the helpers to read it and to loop
 * over its elements. Returns null (or nothing) for a null array.
 */
function emitArrayGlue(context: LLVMCodeGenContext, className: string, member: '__drop' | '__clone',
    write: (array: ArrayGlue) => LLVMIRValue | undefined): void
{
    ensureArrayType(context);
    const name = glueName(`${className}[]`, member);
    const arrayStruct = { kind: 'struct', name: 'class.ECMAScriptArray' } as LLVMIRType;
    const arrayType: LLVMIRType = { kind: 'ptr', to: arrayStruct };
    const returnType = member === '__clone' ? arrayType : llvmVoidType;
    const self: LLVMIRValue = { kind: 'ssa', name: 'this', type: arrayType };
    const block: LLVMIRBasicBlock = { kind: 'block', label: context.nextLabel('array.entry'), instructions: [] };
    const declared = context.module.functions.findIndex(existing => existing.name === name && existing.blocks.length === 0);
    if (declared >= 0)
        context.module.functions.splice(declared, 1);
    context.module.functions.push({ kind: 'function', name, returnType, parameters: [{ name: 'this', type: arrayType }], blocks: [block] });

    const outerBlock = context.currentBlock;
    context.currentBlock = block;
    const out = block.instructions;
    const live = context.nextLabel('array.live'), none = context.nextLabel('array.null');
    const ssa = (register: string, type: LLVMIRType): LLVMIRValue => ({ kind: 'ssa', name: register, type });
    const int = (value: number): LLVMIRValue => ({ kind: 'const-int', value, type: i32Type });
    const address = (array: LLVMIRValue, index: number, type: LLVMIRType): LLVMIRValue =>
    {
        const pointer = context.nextSSA();
        out.push({ kind: 'gep', result: pointer, type: arrayStruct, ptr: array, indices: [int(0), int(index)] });
        return ssa(pointer, { kind: 'ptr', to: type });
    };
    const load = (pointer: LLVMIRValue, type: LLVMIRType): LLVMIRValue =>
    {
        const value = context.nextSSA();
        out.push({ kind: 'load', result: value, type, ptr: pointer as never });
        return ssa(value, type);
    };
    const slot = (data: LLVMIRValue, index: LLVMIRValue): LLVMIRValue =>
    {
        // (registers are numbered in the order they are written)
        const slots = castArrayValue(context, data, { kind: 'ptr', to: bytePointer });
        const pointer = context.nextSSA();
        out.push({ kind: 'gep', result: pointer, type: bytePointer, ptr: slots, indices: [index] });
        return ssa(pointer, { kind: 'ptr', to: bytePointer });
    };
    const each = (length: LLVMIRValue, body: (index: LLVMIRValue) => void): void =>
    {
        const loop = context.nextLabel('array.loop'), inside = context.nextLabel('array.body'), end = context.nextLabel('array.end');
        const counter = context.nextSSA();
        const counterPointer = ssa(counter, { kind: 'ptr', to: i32Type }) as never;
        out.push({ kind: 'alloca', result: counter, type: i32Type });
        out.push({ kind: 'store', value: int(0), ptr: counterPointer });
        out.push({ kind: 'br', label: loop }, { kind: 'label', text: loop });
        const index = load(counterPointer, i32Type);
        const more = context.nextSSA();
        out.push({ kind: 'icmp', result: more, type: i32Type, cond: 'slt', left: index, right: length });
        out.push({ kind: 'condbr', condition: ssa(more, i1Type), thenLabel: inside, elseLabel: end }, { kind: 'label', text: inside });
        body(index);
        const next = context.nextSSA();
        out.push({ kind: 'binop', result: next, op: 'add', left: index, right: int(1), type: i32Type });
        out.push({ kind: 'store', value: ssa(next, i32Type), ptr: counterPointer });
        out.push({ kind: 'br', label: loop }, { kind: 'label', text: end });
    };

    const isNull = context.nextSSA();
    out.push({ kind: 'icmp', result: isNull, type: arrayType, cond: 'eq', left: self, right: { kind: 'const-null', type: arrayType } });
    out.push({ kind: 'condbr', condition: ssa(isNull, i1Type), thenLabel: none, elseLabel: live }, { kind: 'label', text: live });
    const result = write({ self, arrayType, address, load, slot, each, int });
    out.push(result ? { kind: 'ret', value: result } : { kind: 'ret' }, { kind: 'label', text: none });
    out.push(member === '__clone' ? { kind: 'ret', value: { kind: 'const-null', type: arrayType } } : { kind: 'ret' });
    context.currentBlock = outerBlock;
}

type ArrayGlue = {
    self: LLVMIRValue,
    arrayType: LLVMIRType,
    address: (array: LLVMIRValue, index: number, type: LLVMIRType) => LLVMIRValue,
    load: (pointer: LLVMIRValue, type: LLVMIRType) => LLVMIRValue,
    slot: (data: LLVMIRValue, index: LLVMIRValue) => LLVMIRValue,
    each: (length: LLVMIRValue, body: (index: LLVMIRValue) => void) => void,
    int: (value: number) => LLVMIRValue,
};

/**
 * The destructor of an owning `C[]`: each element's destructor in index order, then `free` of the elements and of the
 * array.
 */
function emitArrayDestructor(context: LLVMCodeGenContext, className: string, elementType: LLVMIRType): void
{
    emitArrayGlue(context, className, '__drop', ({ self, address, load, slot, each }) =>
    {
        const data = load(address(self, 1, bytePointer), bytePointer);
        each(load(address(self, 2, i32Type), i32Type), index =>
            emitDestroyCall(context, glueName(className), castArrayValue(context, load(slot(data, index), bytePointer), elementType)));
        emitFree(context, data);
        emitFree(context, self);
        return undefined;
    });
}

/** `clone` of an owning `C[]`: a new array holding a clone of each element */
function emitArrayCloner(context: LLVMCodeGenContext, className: string, elementType: LLVMIRType): void
{
    emitArrayGlue(context, className, '__clone', ({ self, address, load, slot, each, int }) =>
    {
        const copy = emitCopy(context, self as never);
        const data = load(address(self, 1, bytePointer), bytePointer);
        const length = load(address(self, 2, i32Type), i32Type);
        const room = emitCall(context, 'calloc', bytePointer, [length, int(8)]);
        context.currentBlock!.instructions.push({ kind: 'store', value: room, ptr: address(copy, 1, bytePointer) as never });
        // (the new room holds what the array holds, and no more)
        context.currentBlock!.instructions.push({ kind: 'store', value: int(0), ptr: address(copy, 4, i32Type) as never });
        each(length, index =>
        {
            const element = castArrayValue(context, load(slot(data, index), bytePointer), elementType);
            const cloned = emitCall(context, glueName(className, '__clone'), elementType, [element]);
            context.currentBlock!.instructions.push({ kind: 'store', value: castArrayValue(context, cloned, bytePointer), ptr: slot(room, index) as never });
        });
        return copy;
    });
}

/** Adds to the one return of the trusted method `name` the instructions `emit` writes. */
function beforeReturn(context: LLVMCodeGenContext, name: string, emit: (block: LLVMIRBasicBlock, fn: LLVMIRFunction) => void): void
{
    const fn = context.module.functions.find(existing => existing.name === name && existing.blocks.length);
    const block = fn?.blocks.find(candidate => candidate.instructions.some(instruction => instruction.kind === 'ret'));
    if (!fn || !block)
        return void context.reportRecoverableError(`Cannot write the destruction in '${name}'`);

    const rest = block.instructions.splice(block.instructions.findIndex(instruction => instruction.kind === 'ret'));
    const outerBlock = context.currentBlock;
    context.currentBlock = block;
    emit(block, fn);
    block.instructions.push(...rest);
    context.currentBlock = outerBlock;
}

/**
 * What the trusted library classes cannot write themselves: `Lend$T.release()` destroys the value of a destructible
 * `T`, after its own check that there still is one, and `OwnedMap.discard(value)` destroys the value.
 */
export function emitLibraryDestruction(context: LLVMCodeGenContext, declaration: unknown, thisStruct: LLVMIRType): void
{
    const { name, ownershipLendRelease, ownershipDiscard, properties } = declaration as {
        name: string, ownershipLendRelease?: string, ownershipDiscard?: string, properties: { name: string, type: { native: LLVMIRType } }[],
    };
    if (ownershipLendRelease)
        beforeReturn(context, `${name}.release`, block =>
        {
            const index = properties.findIndex(property => property.name === 'value');
            const fieldType = properties[index]!.type.native;
            const pointer = context.nextSSA();
            block.instructions.push({ kind: 'gep', result: pointer, type: thisStruct, ptr: { kind: 'ssa', name: 'this', type: { kind: 'ptr', to: thisStruct } }, indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: index, type: i32Type }] });
            const value = context.nextSSA();
            block.instructions.push({ kind: 'load', result: value, type: fieldType, ptr: { kind: 'ssa', name: pointer, type: { kind: 'ptr', to: fieldType } } });
            emitDestroyCall(context, `${ownershipLendRelease}.__drop`, { kind: 'ssa', name: value, type: fieldType });
        });
    if (ownershipDiscard)
        beforeReturn(context, `${name}.discard`, (_block, fn) =>
        {
            const value = fn.parameters[1]!;
            emitDestroyCall(context, `${ownershipDiscard}.__drop`, { kind: 'ssa', name: value.name, type: value.type });
        });
}

/** `C.__clone(this)`: null for null, else `this.clone()`, or a copy whose owned fields are cloned in turn */
function emitCloner(context: LLVMCodeGenContext, className: string, how: 'method' | 'fields', owned: { name: string, className: string }[],
    fields: { name: string, type: { native: LLVMIRType } }[], thisStruct: LLVMIRType): void
{
    const name = `${className}.__clone`;
    const thisType: LLVMIRType = { kind: 'ptr', to: thisStruct };
    const self: LLVMIRValue = { kind: 'ssa', name: 'this', type: thisType };
    const live = context.nextLabel('clone.live');
    const none = context.nextLabel('clone.null');
    const isNull = context.nextSSA();
    const block: LLVMIRBasicBlock = {
        kind: 'block',
        label: context.nextLabel('clone.entry'),
        instructions: [
            { kind: 'icmp', result: isNull, type: thisType, cond: 'eq', left: self, right: { kind: 'const-null', type: thisType } },
            { kind: 'condbr', condition: { kind: 'ssa', name: isNull, type: i1Type }, thenLabel: none, elseLabel: live },
            { kind: 'label', text: live },
        ],
    };

    const declared = context.module.functions.findIndex(existing => existing.name === name && existing.blocks.length === 0);
    if (declared >= 0)
        context.module.functions.splice(declared, 1);
    context.module.functions.push({ kind: 'function', name, returnType: thisType, parameters: [{ name: 'this', type: thisType }], blocks: [block] });

    const outerBlock = context.currentBlock;
    context.currentBlock = block;
    let result: LLVMIRValue;
    if (how === 'method')
        result = emitCall(context, `${className}.clone`, thisType, [self]);
    else
    {
        result = emitCopy(context, self as never);
        for (const field of owned)
        {
            const index = fields.findIndex(property => property.name === field.name);
            const fieldType = fields[index]!.type.native;
            const pointer = context.nextSSA();
            const slot: LLVMIRValue = { kind: 'ssa', name: pointer, type: { kind: 'ptr', to: fieldType } };
            block.instructions.push({ kind: 'gep', result: pointer, type: thisStruct, ptr: result, indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: index, type: i32Type }] });
            const original = context.nextSSA();
            block.instructions.push({ kind: 'load', result: original, type: fieldType, ptr: slot });
            const cloned = emitCall(context, glueName(field.className, '__clone'), fieldType, [{ kind: 'ssa', name: original, type: fieldType }]);
            block.instructions.push({ kind: 'store', value: cloned, ptr: slot as never });
        }
    }
    block.instructions.push({ kind: 'ret', value: result }, { kind: 'label', text: none }, { kind: 'ret', value: { kind: 'const-null', type: thisType } });
    context.currentBlock = outerBlock;
}
