/**
 * Every ECMAScript `number` and `boolean` is held as a JSValue (DYNAMIC_CALL_PLAN.md, step 4): the storage of a variable
 * is a slot, boxed when written and unboxed when read. Operations keep working on machine values; LLVM removes the pairs
 * that cancel out.
 *
 * In a module of the program a `double` or an `i1` in storage is always an ECMAScript value (native integers are `i32`
 * and friends). The runtime's own modules are native code and are left alone.
 */
import type { LLVMIRFunction, LLVMIRInstruction, LLVMIRModule, LLVMIRType, LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from './codeGenContext.js';
import { fromSlot, slotType, toSlot } from './plugins/slots.js';
import { isRuntimeSource } from '../../shared/source-root.js';

const slotPointer: LLVMIRType = { kind: 'ptr', to: slotType };

function isBoxedKind(type: LLVMIRType | undefined): boolean
{
    return type?.kind === 'double' || type?.kind === 'i1';
}

function bare(name: string): string
{
    return name.replace(/^%/, '');
}

export function boxStorage(module: LLVMIRModule): void
{
    let counter = 0;
    const globals = boxGlobals(module);
    for (const func of module.functions)
    {
        // the slots this function reaches: name of the pointer -> what is read from it
        const slots = new Map<string, LLVMIRType>();
        for (const block of func.blocks)
            for (const instruction of block.instructions)
            {
                if (instruction.kind === 'alloca' && isBoxedKind(instruction.type))
                {
                    slots.set(bare(instruction.result), instruction.type);
                    instruction.type = slotType;
                }
                // a variable shared with a closure: its heap cell, seen through a typed pointer
                else if (instruction.kind === 'cast' && (instruction as { variableStorage?: boolean }).variableStorage
                    && instruction.toType.kind === 'ptr' && isBoxedKind(instruction.toType.to))
                {
                    slots.set(bare(instruction.result), instruction.toType.to);
                    instruction.toType = slotPointer;
                }
            }
        if (!slots.size && !globals.size)
            continue;

        for (const block of func.blocks)
        {
            const out: LLVMIRInstruction[] = [];
            const builder = { currentBlock: { instructions: out }, nextSSA: () =>
            {
                counter++;
                return boxName(counter);
            } } as unknown as LLVMCodeGenContext;
            for (const instruction of block.instructions)
            {
                const pointer = instruction.kind === 'load' || instruction.kind === 'store' ? instruction.ptr as { kind: string; name?: string } : undefined;
                const element = pointer?.name === undefined ? undefined
                    : pointer.kind === 'ssa' ? slots.get(bare(pointer.name)) : globals.get(globalName(pointer.name));
                retype(instruction, slots);
                if (element && pointer!.kind === 'var')
                    (instruction as { ptr: LLVMIRValue }).ptr = { kind: 'var', name: pointer!.name!, type: slotPointer };
                if (element && instruction.kind === 'load')
                {
                    const word = builder.nextSSA();
                    out.push({ ...instruction, result: word, type: slotType });
                    fromSlot(builder, { kind: 'ssa', name: word, type: slotType }, element);
                    // the last conversion defines the name the rest of the function reads
                    (out.at(-1) as { result: string }).result = instruction.result;
                }
                else if (element && instruction.kind === 'store')
                    out.push({ ...instruction, value: toSlot(builder, instruction.value)! });
                else
                    out.push(instruction);
            }
            block.instructions = out;
        }
    }
}

function globalName(name: string): string
{
    return name.replace(/^@/, '');
}

/**
 * Module-level variables. `boxedElement` says what a global that is now a slot holds: an importing module reads it, and
 * tells apart a global of the program from one of the runtime (which stays a machine value).
 */
function boxGlobals(module: LLVMIRModule): Map<string, LLVMIRType>
{
    const boxed = new Map<string, LLVMIRType>();
    for (const global of module.globals as unknown as BoxedGlobal[])
    {
        const element = global.external ? global.boxedElement : isBoxedKind(global.type) ? global.type : undefined;
        if (!element)
            continue;
        boxed.set(global.name, element);
        global.boxedElement = element;
        global.type = slotType;
        // the initial value is the same constant, encoded (`slotOf`: the renderer writes it as a constant expression)
        if (!global.external && global.value)
            global.value = { kind: 'const-int', value: 0, type: slotType, slotOf: constantOf(global.value, element) } as unknown as LLVMIRValue;
    }
    return boxed;
}

interface BoxedGlobal
{
    name: string;
    type: LLVMIRType;
    external?: boolean;
    value?: LLVMIRValue;
    boxedElement?: LLVMIRType;
}

function constantOf(value: LLVMIRValue, element: LLVMIRType): LLVMIRValue
{
    const raw = (value as { value?: unknown }).value;
    return element.kind === 'i1'
        ? { kind: 'const-int', value: raw ? 1 : 0, type: element }
        // (spelled out: `Number(x)` is not available to the self-compiled compiler)
        : { kind: 'const-float', value: typeof raw === 'number' ? raw : raw ? 1 : 0, type: element };
}

/** every mention of a slot's pointer is now a pointer to a slot */
function retype(node: unknown, slots: Map<string, LLVMIRType>): void
{
    if (!node || typeof node !== 'object')
        return;
    if (Array.isArray(node))
    {
        for (const child of node)
            retype(child, slots);
        return;
    }
    for (const [key, child] of Object.entries(node))
    {
        // (types are shared and hold no value names)
        if (key === 'type' || key === 'toType' || !child || typeof child !== 'object')
            continue;
        const value = child as { kind?: string; name?: string };
        // values are shared between instructions: replaced, not changed
        if (value.kind === 'ssa' && typeof value.name === 'string' && slots.has(bare(value.name)))
            (node as Record<string, unknown>)[key] = { ...value, type: slotPointer } as LLVMIRValue;
        else if (Array.isArray(child))
            for (let index = 0; index < child.length; index++)
            {
                const item = child[index] as { kind?: string; name?: string };
                if (item?.kind === 'ssa' && typeof item.name === 'string' && slots.has(bare(item.name)))
                    child[index] = { ...item, type: slotPointer };
                else
                    retype(item, slots);
            }
        else
            retype(child, slots);
    }
}

export interface CompiledModule
{
    /** path of the source file */
    source: string;
    ir: LLVMIRModule;
}


function hasBoxedSignature(func: LLVMIRFunction): boolean
{
    return isBoxedKind(func.returnType) || func.parameters.some(parameter => isBoxedKind(parameter.type));
}

/**
 * The functions whose parameters and results become slots: other modules call them by name. Defined by the program, and by no
 * runtime module (a generic specialised in both is one symbol after linking).
 */
export function functionsTakingSlots(modules: CompiledModule[]): Set<string>
{
    const exported = new Set<string>();
    const native = new Set<string>();
    for (const { source, ir } of modules)
        for (const func of ir.functions)
            if (func.blocks.length && func.linkage !== 'internal' && func.linkage !== 'private')
                (isRuntimeSource(source) ? native : hasBoxedSignature(func) ? exported : new Set<string>()).add(func.name);
    for (const name of native)
        exported.delete(name);
    return exported;
}

/** whether `boxSignatures` changes the runtime module `ir`: only when it names one of `takingSlots` (it calls the program) */
export function boxesRuntimeModule(ir: LLVMIRModule, takingSlots: Set<string>): boolean
{
    for (const func of ir.functions)
        if (takingSlots.has(func.name) && !func.blocks.length)
            return true;
    return false;
}

/**
 * Parameters and results of the program's functions are slots too. The callers must agree, and an imported function is
 * declared before its module may be compiled: so this runs once over every module of the program, before they are written.
 * Functions of the runtime and of C keep machine values.
 */
export function boxSignatures(modules: CompiledModule[]): void
{
    const exported = functionsTakingSlots(modules);
    const native = new Set<string>();
    for (const { source, ir } of modules)
        if (isRuntimeSource(source))
            for (const func of ir.functions)
                if (func.blocks.length && func.linkage !== 'internal' && func.linkage !== 'private')
                    native.add(func.name);

    let counter = 0;
    const next = (): string => `abi.${counter++}`;
    const seen = new Set<LLVMIRModule>();
    for (const { source, ir } of modules)
    {
        if (seen.has(ir))
            continue;
        seen.add(ir);
        const program = !isRuntimeSource(source);
        // the names that take slots, as this module sees them (a private function of the same name is another one)
        const boxed = new Set(exported);
        for (const func of ir.functions)
            if (func.blocks.length && hasBoxedSignature(func))
            {
                if (program && !native.has(func.name))
                    boxed.add(func.name);
                else
                    boxed.delete(func.name);
            }

        for (const func of ir.functions)
        {
            // calls first: they read the types the values have in the body
            for (const block of func.blocks)
                block.instructions = boxCalls(block.instructions, boxed, native, program, next);
            if (boxed.has(func.name) && hasBoxedSignature(func))
                boxDefinition(func, next);
        }
    }
}

const builderInto = (instructions: LLVMIRInstruction[], next: () => string): LLVMCodeGenContext =>
    ({ currentBlock: { instructions }, nextSSA: next }) as unknown as LLVMCodeGenContext;

/** `value` unboxed into `result`: the last conversion defines that name */
function unboxInto(instructions: LLVMIRInstruction[], next: () => string, result: string, word: string, type: LLVMIRType): void
{
    fromSlot(builderInto(instructions, next), { kind: 'ssa', name: word, type: slotType }, type);
    (instructions.at(-1) as { result: string }).result = result;
}

/** whether `call` goes through a method table to a function of the runtime (`emitVirtualCall` names it), with a number it takes or gives */
function reachesNative(call: LLVMIRInstruction & { kind: 'call' }, native: Set<string>): boolean
{
    const implementation = (call as { implementation?: string }).implementation;
    return implementation !== undefined && native.has(implementation) && (call.type.kind === 'double' || call.args.some(arg => arg.type.kind === 'double'));
}

function boxCalls(instructions: LLVMIRInstruction[], boxed: Set<string>, native: Set<string>, program: boolean, next: () => string): LLVMIRInstruction[]
{
    const out: LLVMIRInstruction[] = [];
    for (const instruction of instructions)
    {
        // a pointer to one of the program's functions (a virtual method) takes slots as the function does, one to a method of the runtime machine values
        // (a boolean is the lowest bit of its slot: it reads the same)
        if (instruction.kind !== 'call' || reachesNative(instruction, native) || !(instruction.func.kind === 'var' ? boxed.has(globalName(instruction.func.name)) : program))
        {
            out.push(instruction);
            continue;
        }
        const args = instruction.args.map(arg => isBoxedKind(arg.type) ? toSlot(builderInto(out, next), arg)! : arg);
        const signature = instruction.func.type as { kind: string; returnType?: LLVMIRType; parameters?: { name: string; type: LLVMIRType }[] };
        let func = instruction.func;
        if (signature.kind === 'function')
        {
            const returnType: LLVMIRType | undefined = isBoxedKind(signature.returnType) ? slotType : signature.returnType;
            const parameters = signature.parameters!.map(parameter => isBoxedKind(parameter.type) ? { name: parameter.name, type: slotType } : parameter);
            const type: unknown = { ...signature, returnType, parameters };
            const callee = instruction.func as unknown as { kind: 'var'; name: string; type: unknown };
            const rebuilt: any = { kind: callee.kind, name: callee.name, type };
            func = rebuilt;
        }
        const returned = instruction.type;
        if (instruction.result !== undefined && isBoxedKind(returned))
        {
            const word = next();
            out.push({ ...instruction, func, args, result: word, type: slotType });
            unboxInto(out, next, instruction.result, word, returned);
        }
        else
            out.push({ ...instruction, func, args, type: isBoxedKind(returned) ? slotType : returned });
    }
    return out;
}

function boxDefinition(func: LLVMIRFunction, next: () => string): void
{
    const entry: LLVMIRInstruction[] = [];
    func.parameters = func.parameters.map(parameter =>
    {
        if (!isBoxedKind(parameter.type))
            return parameter;
        if (!func.blocks.length)
            return { ...parameter, type: slotType };
        const word = `${bare(parameter.name)}.slot`;
        unboxInto(entry, next, bare(parameter.name), word, parameter.type);
        return { ...parameter, name: word, type: slotType };
    });
    if (isBoxedKind(func.returnType))
    {
        func.returnType = slotType;
        for (const block of func.blocks)
        {
            const out: LLVMIRInstruction[] = [];
            for (const instruction of block.instructions)
                out.push(instruction.kind === 'ret' && instruction.value
                    ? { ...instruction, value: toSlot(builderInto(out, next), instruction.value)! }
                    : instruction);
            block.instructions = out;
        }
    }
    func.blocks[0]?.instructions.unshift(...entry);
}

function boxName(id: number): string
{
    return `box.${id}`;
}
