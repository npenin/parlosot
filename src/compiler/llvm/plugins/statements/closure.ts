import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { emitFunctionDescription, emitFunctionPrototype } from './plain-class.js';
import { f64Type, i1Type, i32Type, i64Type, i8Type, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { emitCall, castArrayValue } from '../parser/array-emit.js';
import { fromSlot, slotType, toSlot } from '../slots.js';
import { convertArgument, convertResult, isSlotType } from '../erasure.js';
import { boxingEnabled, callValueFunction, isValuePointer } from '../value-emit.js';
import { coerceNumeric } from '../../numeric-coerce.js';

/**
 * Function values (lambdas, function expressions, callbacks) are closures: a heap object
 * `{ i8* fn, i8* env }`. `fn` takes the environment as its hidden first argument; `env` is an array
 * of pointer-sized slots holding the captured variables (captured by value).
 */
export { bytePointer, closureStruct, closurePointer } from './closure-types.js';
import { bytePointer, closureSize, closureStruct, closurePointer, returnKindOf, returnKindShift, parameterKindsOf } from './closure-types.js';
import { closureHeader } from '../../object-header.js';
import { isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

export function ensureClosureType(context: LLVMCodeGenContext): void
{
    if (!context.module.globals.some(global => global.name === closureStruct.name))
        context.module.globals.push({ kind: 'global', name: closureStruct.name, type: closureStruct });
}

/** bit of the closure flags: the function reads `this`; a call as `receiver.f()` leaves the receiver in `thisSlot` for it (see `takeThis`) */
export const thisFlag = 4;
/** bit of the closure flags: the first parameter is the receiver (an accessor: `get x() {}` takes the object read) */
export const explicitThisFlag = 8;
export const thisSlot = '__tsn_this';

/** the receiver of the call under way, for a function that reads `this`: the call stores it, the function takes it (and leaves null behind) */
export function ensureThisSlot(context: LLVMCodeGenContext): void
{
    if (context.module.globals.some(global => global.name === thisSlot))
        return;
    context.module.globals.push({ kind: 'global', name: thisSlot, type: bytePointer, value: { kind: 'const-null', type: bytePointer }, linkage: 'linkonce_odr' });
    // `tsn_set_this(self)`: what a call made by the runtime (a getter given to `Object.defineProperty`) uses
    const block = { kind: 'block' as const, label: 'tsn_set_this_entry', instructions: [] as import('../../../../llvm-adapter/llvm-ir-ast.js').LLVMIRInstruction[] };
    block.instructions.push(
        { kind: 'store', value: { kind: 'ssa', name: 'self', type: bytePointer }, ptr: { kind: 'var', name: thisSlot, type: { kind: 'ptr', to: bytePointer } } },
        { kind: 'ret' });
    context.module.functions.push({ kind: 'function', name: 'tsn_set_this', returnType: { kind: 'void' }, parameters: [{ name: 'self', type: bytePointer }], blocks: [block], linkage: 'linkonce_odr' });
}

/** the receiver a call left for this function (null when it was called without one) */
export function takeThis(context: LLVMCodeGenContext): LLVMIRValue
{
    ensureThisSlot(context);
    const slot = { kind: 'var' as const, name: thisSlot, type: { kind: 'ptr' as const, to: bytePointer } };
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result, type: bytePointer, ptr: slot });
    context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-null', type: bytePointer }, ptr: slot });
    return { kind: 'ssa', name: result, type: bytePointer };
}

const cast = (context: LLVMCodeGenContext, op: 'bitcast', value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue =>
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op, result, value, toType });
    return { kind: 'ssa', name: result, type: toType };
};

function fieldPointer(context: LLVMCodeGenContext, closure: LLVMIRValue, index: number, type: LLVMIRType): LLVMIRValue
{
    ensureClosureType(context);
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result, type: closureStruct, ptr: closure,
        // (field numbers are counted after the header: fn 0, env 1, flags 2, takes 3)
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: index + 1, type: i32Type }],
    });
    return { kind: 'ssa', name: result, type: { kind: 'ptr', to: type } };
}

/**
 * Every closure is called with the SAME convention, whatever its signature: parameters and result are pointer-sized slots
 * (generic `T` code cannot know the concrete types). A lifted function keeps its concrete signature; `name.__abi` is the entry
 * the closure object points to: it converts the slots to the concrete parameters, calls, and converts the result back.
 */
function emitSlotEntry(context: LLVMCodeGenContext, concrete: { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }, asMethod = false): { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }
{
    const explicit = concrete.parameters.slice(1);
    // a method (`this` first): the entry takes the receiver where a closure takes its environment, and hands it on as `this`
    const abiName = `${concrete.name}.${asMethod ? '__mabi' : '__abi'}`;
    const abiParameters: { name: string; type: LLVMIRType }[] = [];
    for (let i = 0; i < explicit.length; i++)
        abiParameters.push({ name: slotName(i), type: slotType });
    // also when the function returns nothing: its caller may expect a value, and gets `undefined`
    const entryFunction = { name: abiName, returnType: slotType, parameters: [{ name: '__env', type: bytePointer }, ...abiParameters] };
    if (context.module.functions.some(func => func.name === abiName))
        return entryFunction;

    const block = { kind: 'block' as const, label: `${abiName}_entry`, instructions: [] as import('../../../../llvm-adapter/llvm-ir-ast.js').LLVMIRInstruction[] };
    context.module.functions.push({
        kind: 'function', ...entryFunction, blocks: [block],
        // (a lambda, or the thunk of a named function: every module that needs one has its own)
        ...(concrete.name.startsWith('lambda.') || concrete.name.endsWith('.__thunk') ? { linkage: 'internal' as const } : {}),
    });
    const outer = context.currentBlock;
    context.currentBlock = block;
    try
    {
        const environment: LLVMIRValue = { kind: 'ssa', name: '__env', type: bytePointer };
        const args: LLVMIRValue[] = [asMethod && concrete.parameters[0] && isPointer(concrete.parameters[0].type) && !isSlotType(concrete.parameters[0].type)
            ? cast(context, 'bitcast', environment, concrete.parameters[0].type)
            : environment];
        explicit.forEach((parameter, i) =>
        {
            const slot: LLVMIRValue = { kind: 'ssa', name: slotName(i), type: slotType };
            args.push(isSlotType(parameter.type) ? slot : fromSlot(context, slot, parameter.type) ?? slot);
        });
        const result = concrete.returnType.kind === 'void' ? undefined : context.nextSSA();
        block.instructions.push({
            kind: 'call', ...(result ? { result } : {}),
            func: { kind: 'var', name: concrete.name, type: { kind: 'function', returnType: concrete.returnType, parameters: concrete.parameters } },
            args, type: concrete.returnType,
        });
        if (!result)
            block.instructions.push({ kind: 'ret', value: { kind: 'const-null', type: slotType } });
        else
        {
            const value: LLVMIRValue = { kind: 'ssa', name: result, type: concrete.returnType };
            block.instructions.push({ kind: 'ret', value: isSlotType(concrete.returnType) ? value : toSlot(context, value) ?? value });
        }
    }
    finally
    {
        context.currentBlock = outer;
    }
    return entryFunction;
}

/** `{ fn, env }` for a lifted function and its captured slots (already converted to slots) */
export function emitClosure(context: LLVMCodeGenContext, concrete: { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }, slots: LLVMIRValue[], asMethod = false, shape?: { arity: number; rest: boolean; usesThis?: boolean; explicitThis?: boolean }): LLVMIRValue
{
    ensureClosureType(context);
    const fn = emitSlotEntry(context, concrete, asMethod);
    let env: LLVMIRValue = { kind: 'const-null', type: bytePointer };
    if (slots.length)
    {
        env = emitCall(context, 'calloc', bytePointer, [
            { kind: 'const-int', value: slots.length, type: i32Type },
            { kind: 'const-int', value: 8, type: i32Type },
        ]);
        const table = cast(context, 'bitcast', env, { kind: 'ptr', to: slotType });
        slots.forEach((slot, i) =>
        {
            const entry = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'gep', result: entry, type: slotType, ptr: table, indices: [{ kind: 'const-int', value: i, type: i32Type }] });
            // the environment holds slots, whatever was captured
            context.currentBlock!.instructions.push({ kind: 'store', value: { ...slot, type: slotType }, ptr: { kind: 'ssa', name: entry, type: { kind: 'ptr', to: slotType } } });
        });
    }
    const raw = emitCall(context, 'calloc', bytePointer, [
        { kind: 'const-int', value: 1, type: i32Type },
        { kind: 'const-int', value: closureSize, type: i32Type },
    ]);
    const closure = castArrayValue(context, raw, closurePointer);
    const functionPointer: LLVMIRType = { kind: 'ptr', to: { kind: 'function', returnType: fn.returnType, parameters: fn.parameters } };
    const asBytes = cast(context, 'bitcast', { kind: 'var', name: fn.name, type: functionPointer }, bytePointer);
    context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: closureHeader, type: i32Type }, ptr: fieldPointer(context, closure, -1, i32Type) });
    context.currentBlock!.instructions.push({ kind: 'store', value: asBytes, ptr: fieldPointer(context, closure, 0, bytePointer) });
    context.currentBlock!.instructions.push({ kind: 'store', value: env, ptr: fieldPointer(context, closure, 1, bytePointer) });
    // bit 0: a method closure; the upper bits: what it returns (see `returnKindOf`)
    // bit 1: the last parameter is a packed `...rest` array; bits 16..23: how many parameters the function declares (see `closureArity`)
    const flags = (asMethod ? 1 : 0) + (shape?.rest ? 2 : 0) + (shape?.usesThis ? thisFlag : 0) + (shape?.explicitThis ? explicitThisFlag : 0) + returnKindOf(concrete.returnType) * 256 + (shape ? Math.min(shape.arity, 255) * 65536 : 0); // `returnKindShift` of closure-types.ts (an imported constant is not a number operand yet)
    if (flags)
        context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: flags, type: i32Type }, ptr: fieldPointer(context, closure, 2, i32Type) });
    const takes = parameterKindsOf(concrete.parameters.slice(1), !!shape?.rest);
    if (takes)
        context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-int', value: takes, type: i32Type }, ptr: fieldPointer(context, closure, 3, i32Type) });
    return closure;
}

/** Inside a lifted function: the value of captured slot `index` as `type` */
export function loadCapture(context: LLVMCodeGenContext, env: LLVMIRValue, index: number, type: LLVMIRType): LLVMIRValue
{
    const table = cast(context, 'bitcast', env, { kind: 'ptr', to: slotType });
    const entry = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'gep', result: entry, type: slotType, ptr: table, indices: [{ kind: 'const-int', value: index, type: i32Type }] });
    const slot = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: slot, type: slotType, ptr: { kind: 'ssa', name: entry, type: { kind: 'ptr', to: slotType } } });
    const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: slotType };
    return isSlotType(type) ? { ...slotValue, type } : fromSlot(context, slotValue, type) ?? slotValue;
}

export function captureSlot(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue
{
    return toSlot(context, value) ?? value;
}

/** how many argument slots a call of a function value passes at least */
const paddedArguments = 6;

/** `closure(args)`: load `fn` and `env`, call `fn(env, args...)` (slots in, slot out: see `emitSlotEntry`) */
export function callClosure(context: LLVMCodeGenContext, closure: LLVMIRValue, returnType: LLVMIRType, parameters: { name: string; type: LLVMIRType }[], args: LLVMIRValue[], receiver?: LLVMIRValue): LLVMIRValue | undefined
{
    const fnField = fieldPointer(context, closure, 0, bytePointer);
    const rawFn = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: rawFn, type: bytePointer, ptr: fnField });
    const envField = fieldPointer(context, closure, 1, bytePointer);
    const env = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: env, type: bytePointer, ptr: envField });
    let environment: LLVMIRValue = { kind: 'ssa', name: env, type: bytePointer };
    if (receiver)
    {
        // called as `receiver.f(...)`: a method closure takes the receiver where a function closure takes its own environment
        const flagsField = fieldPointer(context, closure, 2, i32Type);
        const flags = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'load', result: flags, type: i32Type, ptr: flagsField });
        const methodBit = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'binop', op: 'and', result: methodBit, type: i32Type, left: { kind: 'ssa', name: flags, type: i32Type }, right: { kind: 'const-int', value: 1, type: i32Type } });
        const isMethod = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'icmp', result: isMethod, type: i32Type, cond: 'ne', left: { kind: 'ssa', name: methodBit, type: i32Type }, right: { kind: 'const-int', value: 0, type: i32Type } });
        const receiverBytes = isSlotType(receiver.type) ? receiver : cast(context, 'bitcast', receiver, bytePointer);
        // a function that reads `this` takes the receiver from `thisSlot`; any other call leaves it empty
        ensureThisSlot(context);
        const thisBit = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'binop', op: 'and', result: thisBit, type: i32Type, left: { kind: 'ssa', name: flags, type: i32Type }, right: { kind: 'const-int', value: thisFlag, type: i32Type } });
        const readsThis = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'icmp', result: readsThis, type: i32Type, cond: 'ne', left: { kind: 'ssa', name: thisBit, type: i32Type }, right: { kind: 'const-int', value: 0, type: i32Type } });
        const handed = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'select', result: handed, condition: { kind: 'ssa', name: readsThis, type: { kind: 'i1' } },
            trueValue: receiverBytes, falseValue: { kind: 'const-null', type: bytePointer }, type: bytePointer,
        });
        context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'ssa', name: handed, type: bytePointer }, ptr: { kind: 'var', name: thisSlot, type: { kind: 'ptr', to: bytePointer } } });
        const chosen = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'select', result: chosen, condition: { kind: 'ssa', name: isMethod, type: { kind: 'i1' } },
            trueValue: receiverBytes, falseValue: environment, type: bytePointer,
        });
        environment = { kind: 'ssa', name: chosen, type: bytePointer };
    }
    const slotArgs = args.map((arg, i) =>
    {
        const converted = parameters[i] ? convertArgument(context, arg, parameters[i]!.type) : arg;
        return isSlotType(converted.type) ? converted : toSlot(context, converted) ?? converted;
    });
    // the closure may declare more parameters than this call knows (optional ones left out of a call by name or through
    // a narrower signature): the extra slots are `undefined`, not what the registers happen to hold. Ignored otherwise.
    while (slotArgs.length < paddedArguments)
        slotArgs.push({ kind: 'const-null', type: slotType });
    // every entry returns a slot, whether this call wants it or not (on wasm the signature of an indirect call is checked)
    const slotReturn = slotType;
    const functionType = { kind: 'function' as const, returnType: slotReturn, parameters: [{ name: '__env', type: bytePointer }, ...slotArgs.map((arg, i) => ({ name: slotName(i), type: arg.type }))] };
    const callee = cast(context, 'bitcast', { kind: 'ssa', name: rawFn, type: bytePointer }, { kind: 'ptr', to: functionType });
    // (named also when unwanted: the call takes a register number)
    const register = context.nextSSA();
    const result = returnType.kind === 'void' ? undefined : register;
    context.currentBlock!.instructions.push({
        kind: 'call', result: register,
        func: { kind: 'ssa', name: (callee as { name: string }).name, type: callee.type },
        args: [environment, ...slotArgs], type: slotReturn,
    });
    if (result && boxingEnabled(context) && isValuePointer(returnType))
    {
        // the signature says `any` but the closure may be the implementation of a more precise one (`parse(..)` of a plugin returns its result
        // object itself): the closure's own return kind tells how to box what came back
        const slot: LLVMIRValue = { kind: 'ssa', name: result, type: slotReturn };
        const bits = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'cast', op: 'ptrtoint', result: bits, value: slot, toType: i64Type });
        const asNumber = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result: asNumber, value: { kind: 'ssa', name: bits, type: i64Type }, toType: f64Type });
        const asFlag = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'icmp', result: asFlag, type: i64Type, cond: 'ne', left: { kind: 'ssa', name: bits, type: i64Type }, right: { kind: 'const-int', value: 0, type: i64Type } });
        const kind = closureReturnKind(context, closure);
        const kindNumber: LLVMIRValue = coerceNumeric(kind, f64Type, context) ?? kind;
        return callValueFunction(context, 'fromDynamic', [kindNumber, slot, { kind: 'ssa', name: asNumber, type: f64Type }, { kind: 'ssa', name: asFlag, type: i1Type }], returnType);
    }
    if (result && returnType.kind === 'i1')
    {
        // a caller that wants a boolean (`some(g => g.items.length)`) may be handed a closure that returns a number: that one is truthy unless 0 / NaN
        const asBoolean = convertResult(context, { kind: 'ssa', name: result, type: slotReturn }, returnType);
        const slot: LLVMIRValue = { kind: 'ssa', name: result, type: slotReturn };
        const asNumber = fromSlot(context, slot, f64Type)!;
        const numberTruth = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'fcmp', result: numberTruth, type: f64Type, cond: 'one', left: asNumber, right: { kind: 'const-float', value: 0, type: f64Type } });
        const kind = closureReturnKind(context, closure);
        const isNumber = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'icmp', result: isNumber, type: i32Type, cond: 'eq', left: kind, right: { kind: 'const-int', value: 2, type: i32Type } });
        const chosen = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'select', result: chosen, condition: { kind: 'ssa', name: isNumber, type: i1Type },
            trueValue: { kind: 'ssa', name: numberTruth, type: i1Type }, falseValue: asBoolean, type: i1Type,
        });
        return { kind: 'ssa', name: chosen, type: i1Type };
    }
    return result ? convertResult(context, { kind: 'ssa', name: result, type: slotReturn }, returnType) : undefined;
}

/** identifiers used in `node` (`referenced`) and names it declares itself (`declared`: locals, nested parameters) */
export function collectNames(node: unknown, declared: Set<string>, referenced: Set<string>, seen = new Set<object>()): void
{
    if (typeof node !== 'object' || node === null || seen.has(node))
        return;
    seen.add(node);
    const candidate = node as { type?: string; statementKind?: string; name?: unknown; parameters?: { name?: unknown }[] };
    if (candidate.type === 'param' && typeof candidate.name === 'string')
        referenced.add(candidate.name);
    // a name written where a type is expected can be a value's (`x instanceof c`); one that is no local is never captured
    if ((candidate as { kind?: string }).kind === 'typeRef' && typeof candidate.name === 'string')
        referenced.add(candidate.name);
    if ((candidate.statementKind === 'variable-declaration' || (candidate.statementKind === 'class-declaration' && (candidate as { capturing?: boolean }).capturing)) && typeof candidate.name === 'string')
        declared.add(candidate.name);
    // a nested function has names of its own: of what it uses, only what it does not declare is used from outside it
    if (candidate.type === 'function-declaration')
    {
        const own = new Set<string>();
        for (const param of candidate.parameters ?? [])
            if (typeof param.name === 'string')
                own.add(param.name);
        const used = new Set<string>();
        for (const child of Object.values(node))
            collectNames(child, own, used, seen);
        for (const name of used)
            if (!own.has(name))
                referenced.add(name);
        return;
    }
    for (const child of Array.isArray(node) ? node : Object.values(node))
        collectNames(child, declared, referenced, seen);
}

/** what the methods and the constructor of a class that captures use from outside themselves (nothing for any other node) */
export function namesCapturedByClass(node: unknown): Set<string>
{
    const result = new Set<string>();
    // (the type of such a class is marked `capturing` too)
    const declaration = node as { statementKind?: string; capturing?: boolean; methods?: unknown[]; constructor?: unknown; extends?: { name?: unknown } };
    if (declaration.statementKind !== 'class-declaration' || !declaration.capturing || !declaration.methods)
        return result;
    for (const member of [declaration.constructor, ...declaration.methods] as { parameters?: { name?: unknown }[]; body?: unknown }[])
    {
        const declared = new Set<string>((member.parameters ?? []).map(parameter => String(parameter.name)));
        const referenced = new Set<string>();
        collectNames(member.body, declared, referenced);
        for (const name of referenced)
            if (!declared.has(name))
                result.add(name);
    }
    // `super` reads the base class
    if (typeof declaration.extends?.name === 'string')
        result.add(declaration.extends.name);
    return result;
}

/** names of variables some lambda inside `node` uses from outside itself: these must live on the heap */
export function capturedByLambdas(node: unknown, seen = new Set<object>()): Set<string>
{
    const result = new Set<string>();
    const visit = (value: unknown): void =>
    {
        if (typeof value !== 'object' || value === null || seen.has(value))
            return;
        seen.add(value);
        const candidate = value as { type?: string; name?: unknown; parameters?: { name?: unknown }[]; body?: unknown };
        // the members of a class that captures are closures too
        for (const name of namesCapturedByClass(value))
            result.add(name);
        if (candidate.type === 'function-declaration' && typeof candidate.name === 'string' && candidate.name.startsWith('anonymous<'))
        {
            const declared = new Set<string>((candidate.parameters ?? []).map(parameter => String(parameter.name)));
            const referenced = new Set<string>();
            collectNames(candidate.body, declared, referenced);
            for (const name of referenced)
                if (!declared.has(name))
                    result.add(name);
        }
        for (const child of Array.isArray(value) ? value : Object.values(value))
            visit(child);
    };
    visit(node);
    return result;
}

/**
 * A named function used as a value (`const f = twice`, `apply(twice, 3)`): a closure around a thunk
 * `name.__thunk(env, params...)` that forwards to the function.
 */
export function emitFunctionValue(context: LLVMCodeGenContext, name: string, returnType: LLVMIRType, parameters: { name: string; type: LLVMIRType }[], shape?: { arity: number; rest: boolean; usesThis?: boolean; length?: number }): LLVMIRValue
{
    const thunkName = `${name}.__thunk`;
    const thunkParameters = parameters.map((parameter, i) => ({ name: slotName(i), type: parameter.type }));
    if (!context.module.functions.some(func => func.name === thunkName))
    {
        // an imported function (`import { f }`): the symbol of the module that defines it
        const symbol = context.resolveName(name);
        if (!context.module.functions.some(func => func.name === symbol))
            context.module.functions.push({ kind: 'function', name: symbol, returnType, parameters, blocks: [], linkage: 'external' });
        const entry = { kind: 'block' as const, label: `${thunkName}_entry`, instructions: [] as import('../../../../llvm-adapter/llvm-ir-ast.js').LLVMIRInstruction[] };
        context.module.functions.push({
            kind: 'function', name: thunkName, returnType,
            parameters: [{ name: '__env', type: bytePointer }, ...thunkParameters],
            blocks: [entry], linkage: 'internal',
        });
        const outer = context.currentBlock;
        context.currentBlock = entry;
        try
        {
            const args = thunkParameters.map(parameter => ({ kind: 'ssa' as const, name: parameter.name, type: parameter.type }));
            const result = returnType.kind === 'void' ? undefined : context.nextSSA();
            entry.instructions.push({
                kind: 'call', ...(result ? { result } : {}),
                func: { kind: 'var', name: symbol, type: { kind: 'function', returnType, parameters } },
                args, type: returnType,
            });
            entry.instructions.push(result ? { kind: 'ret', value: { kind: 'ssa', name: result, type: returnType } } : { kind: 'ret' });
        }
        finally
        {
            context.currentBlock = outer;
        }
    }
    const create = () => emitClosure(context, { name: thunkName, returnType, parameters: [{ name: '__env', type: bytePointer }, ...thunkParameters] }, [], false, shape);
    if (!shape)
        return create();
    // (`Class.method` and its `$static` spelling are the function `method`)
    const declared = name.slice(name.lastIndexOf('.') + 1).replace('$static', '');
    return emitOneFunctionValue(context, context.resolveName(name), shape.usesThis === true, created =>
    {
        if (boxingEnabled(context))
            emitFunctionDescription(context, created, declared, shape.length ?? shape.arity);
    }, create);
}

/**
 * The one value of a named function, made on first use: `f === f`, and what is put on `f` (`F.prototype.m`) is found again.
 * A function of a `.js` module that reads `this` may be constructed: it gets its `prototype` with it.
 */
function emitOneFunctionValue(context: LLVMCodeGenContext, symbol: string, usesThis: boolean, describe: (created: LLVMIRValue) => void, create: () => LLVMIRValue): LLVMIRValue
{
    const globalName = `${symbol}.__fnvalue`;
    if (!context.module.globals.some(global => (global as { name?: string }).name === globalName))
    {
        const definition = context.module.functions.find(func => func.name === symbol);
        // what other modules name too is merged by the linker; a module's own function stays its own
        const shared = context.resolveName(symbol) !== symbol || !!definition?.blocks.length && definition.linkage !== 'internal';
        context.module.globals.push({ kind: 'global', name: globalName, type: closurePointer, value: { kind: 'const-null', type: closurePointer }, linkage: shared ? 'linkonce_odr' : 'internal' } as never);
    }
    const slot: LLVMIRValue = { kind: 'var', name: globalName, type: { kind: 'ptr', to: closurePointer } };
    const load = (): LLVMIRValue =>
    {
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'load', result, type: closurePointer, ptr: slot });
        return { kind: 'ssa', name: result, type: closurePointer };
    };
    const current = load();
    const missing = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'icmp', result: missing, type: closurePointer, cond: 'eq', left: current, right: { kind: 'const-null', type: closurePointer } });
    const makeLabel = context.nextLabel('fnvalue_make'), madeLabel = context.nextLabel('fnvalue_made');
    context.currentBlock!.instructions.push({ kind: 'condbr', condition: { kind: 'ssa', name: missing, type: { kind: 'i1' } }, thenLabel: makeLabel, elseLabel: madeLabel }, { kind: 'label', text: makeLabel });
    const created = create();
    context.currentBlock!.instructions.push({ kind: 'store', value: created, ptr: slot });
    describe(created);
    if (usesThis && context.options.source?.endsWith('.js'))
        emitFunctionPrototype(context, created);
    context.currentBlock!.instructions.push({ kind: 'br', label: madeLabel }, { kind: 'label', text: madeLabel });
    return load();
}

/** a method (`Foo.m(this, ...)`) as a closure object for a class prototype: called through a property it receives the receiver as `this` */
export function emitMethodClosure(context: LLVMCodeGenContext, fn: { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }): LLVMIRValue
{
    return emitClosure(context, fn, [], true);
}


/** the return kind of a closure (see `returnKindOf`), read from its flags at run time */
export function closureReturnKind(context: LLVMCodeGenContext, closure: LLVMIRValue): LLVMIRValue
{
    const flagsField = fieldPointer(context, closure, 2, i32Type);
    const flags = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: flags, type: i32Type, ptr: flagsField });
    const shifted = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'binop', op: 'udiv', result: shifted, type: i32Type, left: { kind: 'ssa', name: flags, type: i32Type }, right: { kind: 'const-int', value: returnKindShift, type: i32Type } });
    // (the bits above the return kind hold the arity)
    const kind = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'binop', op: 'and', result: kind, type: i32Type, left: { kind: 'ssa', name: shifted, type: i32Type }, right: { kind: 'const-int', value: 255, type: i32Type } });
    return { kind: 'ssa', name: kind, type: i32Type };
}

/** the flags word of a closure, read at run time */
export function closureFlags(context: LLVMCodeGenContext, closure: LLVMIRValue): LLVMIRValue
{
    const field = fieldPointer(context, closure, 2, i32Type);
    const flags = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: flags, type: i32Type, ptr: field });
    return { kind: 'ssa', name: flags, type: i32Type };
}

/** `a0`, `a1`, ...: the name of the i-th slot parameter of a closure entry (digits by hand: no number-to-string in this module) */
export function slotName(i: number): string
{
    const digits = '0123456789';
    if (i < 10)
        return 'a' + digits.charAt(i);
    return 'a' + digits.charAt(Math.floor(i / 10)) + digits.charAt(i % 10);
}

