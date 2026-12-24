import { declareExportWithImports } from '../../../semantic/plugins/type-inference/_declare.js';
import { undecidedParameters, type GenericDeclaration } from '../../../semantic/plugins/type-inference/_object-constraints.js';
import { impurityOf, isInlineFunction } from '../../inline-check.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { i32Type, i8Type, llvmVoidType, type LLVMIRFunction, type LLVMIRModule, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ClassType } from '../../../semantic/plugins/type-inference/_types.js';
import { classModulePath, definingRegisteredClass, lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { runtimeModulePath } from '../../../runtime-classes.js';
import { setRuntimeDeclarer } from '../runtime-declare.js';
import { currentSSA, restoreSSA } from '../../../../llvm-adapter/ssa.js';
import { ImportResolverAnalyzer } from '../../../semantic/plugins/resolve-import/root.js';
import { castArrayValue, emitCall } from '../parser/array-emit.js';
import { convertArgument, isSlotType } from '../erasure.js';
import { lowerSemanticType } from '../type-inference/inferred-type.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };
/** the dispatch table: an array of function pointers stored (as `i8*`) in the first field of an instance */
export const vtableType: LLVMIRType = { kind: 'ptr', to: bytePointer };

/** Semantic class named `className` as seen by the type inference phase. */
export function semanticClass(context: LLVMCodeGenContext, className: string): ClassType<any> | undefined
{
    return lookupRegisteredClass(className);
}

export function findCompiledFunction(context: LLVMCodeGenContext, name: string): LLVMIRFunction | undefined
{
    for (const module of context.options.compiledModules?.values() ?? [])
    {
        const imported = (module.output?.ir as LLVMIRModule | undefined)?.functions.find(func => func.name === name);
        if (imported)
            return imported;
    }
    return undefined;
}

/** the signature of `Class.method` / `Class.constructor` of a plain class, read from the (parsed, inferred) class declaration of a module that has no IR yet */
function declareFromClassDeclaration(context: LLVMCodeGenContext, name: string): LLVMIRFunction | undefined
{
    const dot = name.indexOf('.');
    const className = name.substring(0, dot);
    const memberName = name.substring(dot + 1);
    const modulePath = dot > 0 ? classModulePath(className) ?? runtimeModulePath(className) : undefined;
    const program = modulePath ? context.options.compiledModules?.get(modulePath)?.output?.program : undefined;
    if (!program)
        return undefined;
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    for (const statement of program.statements as unknown as { statementKind?: string; declaration?: unknown; name?: string }[])
    {
        const declaration = (statement.statementKind === 'export-declaration' && statement.declaration ? statement.declaration : statement) as {
            statementKind?: string; name?: string; modifiers?: { isNative?: boolean };
            constructor?: FunctionLike; methods?: (FunctionLike & { name: string; static?: boolean })[];
            accessors?: { name: string; kind: 'get' | 'set'; type: unknown; static?: boolean }[];
        };
        if (declaration.statementKind !== 'class-declaration' || declaration.name !== className)
            continue;
        // (a module of an import cycle asks before the class is inferred: declaring it decides how its constrained type parameters are held)
        if (undecidedParameters(declaration as GenericDeclaration).length)
            declareExportWithImports(context.options as never, modulePath!, program, className);
        const getter = memberName.startsWith('__get_') ? declaration.accessors?.find(accessor => accessor.kind === 'get' && accessor.name === memberName.slice('__get_'.length)) : undefined;
        const member = (getter ? { parameters: [], returnType: getter.type, static: getter.static }
            : memberName === 'constructor' ? declaration.constructor : declaration.methods?.find(method => method.name === memberName)) as (FunctionLike & { static?: boolean }) | undefined;
        if (!member)
            return undefined;
        const parameters: { name: string; type: LLVMIRType }[] = [];
        for (const parameter of member.parameters)
        {
            const lowered = lowerSemanticType(parameter.declaredType as never, typeContext);
            if (lowered?.kind !== 'native')
                return undefined;
            parameters.push({ name: String(parameter.name), type: lowered.native });
        }
        let returnType: LLVMIRType = llvmVoidType;
        if (memberName !== 'constructor')
        {
            const lowered = lowerSemanticType(member.returnType as never, typeContext);
            if (lowered?.kind !== 'native')
                return undefined;
            returnType = lowered.native;
        }
        const isStatic = memberName !== 'constructor' && member.static;
        // a native instance is its own struct, any other object is a `JSObject`
        const receiver = declaration.modifiers?.isNative ? `class.${className}` : 'class.JSObject';
        const thisParameter = isStatic ? [] : [{ name: 'this', type: { kind: 'ptr', to: { kind: 'struct', name: receiver, fields: new Map<string, LLVMIRType>() } } as LLVMIRType }];
        return { kind: 'function', name, returnType, parameters: [...thisParameter, ...parameters], blocks: [], linkage: 'external' } as LLVMIRFunction;
    }
    return undefined;
}

interface FunctionLike { parameters: { name: unknown; declaredType?: unknown }[]; returnType?: unknown }

/** Makes sure `name` is callable from this module: copies the declaration from the module that defines it. */
export function ensureFunctionDeclared(context: LLVMCodeGenContext, name: string): LLVMIRFunction | undefined
{
    const existing = context.module.functions.find(func => func.name === name);
    if (existing)
        return existing;
    let imported = findCompiledFunction(context, name);
    if (!imported)
    {
        // a runtime module that was injected too late to have been compiled yet: compile it now
        const prefix = name.split('.')[0]!;
        const modulePath = runtimeModulePath(prefix) ?? classModulePath(prefix);
        if (modulePath && modulePath !== context.options.source)
        {
            // compiling the module resets the (global) SSA counter: this function's numbering must go on where it was
            const savedSSA = currentSSA();
            try
            {
                ImportResolverAnalyzer.importModule(modulePath, { ...context.options, phases: context.options.allPhases ?? context.options.phases });
            }
            finally
            {
                restoreSSA(savedSSA);
            }
            imported = findCompiledFunction(context, name);
        }
    }
    // the declaring module is still running (an import cycle: it cannot be compiled from inside itself): the declaration comes from its class declaration
    imported ??= declareFromClassDeclaration(context, name);
    // an inline function: its body, here, for LLVM to put where it is called (inline-check.ts)
    const copied = imported ? copyInlineFunction(context, imported) : undefined;
    if (copied)
        return copied;
    if (imported)
    {
        const declaration: LLVMIRFunction = { ...imported, blocks: [], linkage: 'external' };
        context.module.functions.unshift(declaration);
        return declaration;
    }
    return undefined;
}

/**
 * `fn`, an inline function of another module, copied into this one (module-private): with the inline functions it calls, the only globals a
 * pure body names. Undefined when `fn` is not inline or not pure (its module reported that): the caller declares it as usual.
 */
function copyInlineFunction(context: LLVMCodeGenContext, fn: LLVMIRFunction): LLVMIRFunction | undefined
{
    if (!isInlineFunction(fn))
        return undefined;
    const inlineAnywhere = (name: string): boolean => isInlineFunction(context.module.functions.find(func => func.name === name)) || isInlineFunction(findCompiledFunction(context, name));
    if (impurityOf(fn, inlineAnywhere))
        return undefined;
    const copy: LLVMIRFunction = { ...fn, blocks: cloneIR(fn.blocks) as LLVMIRFunction['blocks'], linkage: 'internal', inlineCopy: true };
    context.module.functions.unshift(copy);
    // the inline functions it calls come along
    for (const block of fn.blocks)
        for (const instruction of block.instructions as unknown as { kind: string; func?: { kind: string; name: string } }[])
            if (instruction.kind === 'call' && instruction.func?.kind === 'var' && !instruction.func.name.startsWith('llvm.'))
                ensureFunctionDeclared(context, instruction.func.name.replace(/^@/, ''));
    return copy;
}

setRuntimeDeclarer(ensureFunctionDeclared);

/** The function implementing virtual method `slot` for `cls`: `Definer.slot`. */
export function slotImplementation(context: LLVMCodeGenContext, cls: ClassType<any>, slot: string): LLVMIRFunction | undefined
{
    const definer = definingRegisteredClass(cls, slot);
    return definer ? ensureFunctionDeclared(context, `${definer.name}.${slot}`) : undefined;
}

/**
 * `C.__initvt(this)`: builds C's dispatch table and stores it in the instance. Called by every `new C(...)`
 * before the constructor runs (so a constructor already sees its own class's overrides).
 * The table is allocated per instance (never freed, like all heap data for now).
 */
export function emitVtableInit(context: LLVMCodeGenContext, className: string, cls: ClassType<any>, thisType: LLVMIRType): void
{
    const slots = cls.virtualSlots ?? [];
    const name = `${className}.__initvt`;
    const fn: LLVMIRFunction = {
        kind: 'function',
        name,
        returnType: llvmVoidType,
        parameters: [{ name: 'this', type: thisType }],
        blocks: [{ kind: 'block', label: `${name}_entry`, instructions: [] }],
    };
    const index = context.module.functions.findIndex(func => func.name === name);
    if (index >= 0)
        context.module.functions[index] = fn;
    else
        context.module.functions.push(fn);

    const outer = context.currentBlock;
    context.currentBlock = fn.blocks[0]!;
    try
    {
        const raw = emitCall(context, 'calloc', bytePointer, [
            { kind: 'const-int', value: Math.max(slots.length, 1), type: i32Type },
            { kind: 'const-int', value: 8, type: i32Type },
        ]);
        const table = castArrayValue(context, raw, vtableType);
        slots.forEach((slot, i) =>
        {
            const implementation = slotImplementation(context, cls, slot);
            if (!implementation)
                return;
            const functionPointer: LLVMIRType = { kind: 'ptr', to: { kind: 'function', returnType: implementation.returnType, parameters: implementation.parameters } };
            const asBytes = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'cast', op: 'bitcast', result: asBytes,
                value: { kind: 'var', name: implementation.name, type: functionPointer },
                toType: bytePointer,
            });
            const entry = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'gep', result: entry, type: bytePointer, ptr: table,
                indices: [{ kind: 'const-int', value: i, type: i32Type }],
            });
            context.currentBlock!.instructions.push({
                kind: 'store',
                value: { kind: 'ssa', name: asBytes, type: bytePointer },
                ptr: { kind: 'ssa', name: entry, type: { kind: 'ptr', to: bytePointer } },
            });
        });
        const structType = thisType.kind === 'ptr' ? thisType.to : undefined;
        const field = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'gep', result: field, type: structType!, ptr: { kind: 'ssa', name: 'this', type: thisType },
            indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: 0, type: i32Type }],
        });
        context.currentBlock!.instructions.push({
            kind: 'store', value: table,
            ptr: { kind: 'ssa', name: field, type: { kind: 'ptr', to: vtableType } },
        });
        context.currentBlock!.instructions.push({ kind: 'ret' });
    }
    finally
    {
        context.currentBlock = outer;
    }
}

/**
 * `receiver.method(args)` through the dispatch table. Returns the call result (or `undefined` for void).
 */
export function emitVirtualCall(
    context: LLVMCodeGenContext,
    receiver: LLVMIRValue,
    slotIndex: number,
    returnType: LLVMIRType,
    parameters: { name: string; type: LLVMIRType }[],
    args: LLVMIRValue[],
): LLVMIRValue | undefined
{
    // the table is the first word of the object: read through a cast, as a module that calls a method of a class it never names
    // (a `Map` held by an imported type) has no layout for it
    const tableField = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', result: tableField, op: 'bitcast', value: receiver, toType: { kind: 'ptr', to: vtableType } });
    const table = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'load', result: table, type: vtableType,
        ptr: { kind: 'ssa', name: tableField, type: { kind: 'ptr', to: vtableType } },
    });
    const entry = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result: entry, type: bytePointer, ptr: { kind: 'ssa', name: table, type: vtableType },
        indices: [{ kind: 'const-int', value: slotIndex, type: i32Type }],
    });
    const rawFunction = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'load', result: rawFunction, type: bytePointer,
        ptr: { kind: 'ssa', name: entry, type: { kind: 'ptr', to: bytePointer } },
    });
    const functionType = { kind: 'function' as const, returnType, parameters: [{ name: 'this', type: receiver.type }, ...parameters] };
    const functionPointer: LLVMIRType = { kind: 'ptr', to: functionType };
    const callee = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'cast', op: 'bitcast', result: callee,
        value: { kind: 'ssa', name: rawFunction, type: bytePointer },
        toType: functionPointer,
    });
    const result = returnType.kind === 'void' ? undefined : context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call',
        ...(result ? { result } : {}),
        func: { kind: 'ssa', name: callee, type: functionPointer },
        args: [receiver, ...args],
        type: returnType,
    });
    return result ? { kind: 'ssa', name: result, type: returnType } : undefined;
}


/** `D*` passed where `B*` is expected (D extends B, B's fields are a prefix of D's): a bitcast. */
export function upcastPointer(context: LLVMCodeGenContext, value: LLVMIRValue, target: LLVMIRType): LLVMIRValue
{
    if (value.type.kind !== 'ptr' || target.kind !== 'ptr')
        return value;
    const from = value.type.to, to = target.to;
    if (from.kind !== 'struct' || to.kind !== 'struct' || from.name === to.name)
        return value;
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result, value, toType: target });
    return { kind: 'ssa', name: result, type: target };
}

/**
 * Calls instance method `method` of class `cls` on `receiver`: through the vtable when the class is part of
 * a hierarchy, otherwise directly (on the class that declares it). `null` when the method cannot be found.
 */
export function emitMethodCallOn(context: LLVMCodeGenContext, receiver: LLVMIRValue, cls: ClassType<any>, method: string, args: LLVMIRValue[]): LLVMIRValue | undefined | null
{
    const definer = definingRegisteredClass(cls, method);
    const implementation = definer ? ensureFunctionDeclared(context, `${definer.name}.${method}`) : undefined;
    if (!implementation)
        return null;
    const parameters = implementation.parameters.slice(1);
    const converted = args.map((arg, i) =>
    {
        const target = parameters[i]?.type;
        if (!target)
            return arg;
        if (isPointer(arg.type) && target.kind === 'ptr' && !isSlotType(target))
            return upcastPointer(context, arg, target);
        return convertArgument(context, arg, target);
    });
    const slot = cls.virtualSlots?.indexOf(method) ?? -1;
    if (slot >= 0)
        return emitVirtualCall(context, receiver, slot, implementation.returnType, parameters, converted);

    // (the cast first: unnamed values are numbered in the order they are written)
    const self = upcastPointer(context, receiver, implementation.parameters[0]!.type);
    const result = implementation.returnType.kind === 'void' ? undefined : context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call',
        ...(result ? { result } : {}),
        func: { kind: 'var', name: implementation.name, type: { kind: 'function', returnType: implementation.returnType, parameters: implementation.parameters } },
        args: [self, ...converted],
        type: implementation.returnType,
    });
    return result ? { kind: 'ssa', name: result, type: implementation.returnType } : undefined;
}

/**
 * A deep copy of IR data (arrays, plain objects, the `Map`s struct types hold), as `structuredClone` makes one, which the natively
 * compiled compiler does not have. What is shared stays shared in the copy (`memo`), cycles included.
 */
function cloneIR(value: unknown, memo: Map<object, unknown> = new Map()): unknown
{
    if (value === null || typeof value !== 'object')
        return value;
    const known = memo.get(value);
    if (known !== undefined)
        return known;
    if (value instanceof Map)
    {
        const copy = new Map<unknown, unknown>();
        memo.set(value, copy);
        for (const [key, entry] of value)
            copy.set(cloneIR(key, memo), cloneIR(entry, memo));
        return copy;
    }
    if (Array.isArray(value))
    {
        const copy: unknown[] = [];
        memo.set(value, copy);
        for (const item of value)
            copy.push(cloneIR(item, memo));
        return copy;
    }
    const copy: Record<string, unknown> = {};
    memo.set(value, copy);
    for (const [key, entry] of Object.entries(value))
        copy[key] = cloneIR(entry, memo);
    return copy;
}
