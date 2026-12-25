/** The stack slots (`alloca`) of a function, and the registers that hold an address in one. */
import type { LLVMIRFunction, LLVMIRInstruction, LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';

/** a name without its sigil */
export function bare(name: string): string
{
    return name.replace(/^[%@]/, '');
}

/** the addresses a memory instruction reads or writes */
export function pointersOf(instruction: LLVMIRInstruction): LLVMIRValue[]
{
    if (instruction.kind === 'load' || instruction.kind === 'store')
        return [instruction.ptr];
    if (instruction.kind === 'memcpy')
        return [instruction.dest, instruction.src];
    if (instruction.kind === 'memset')
        return [instruction.dest];
    return [];
}

export class StackSlots
{
    readonly all = new Set<string>();
    /** the ones whose address goes where it is not followed: a call, memory, a `phi` */
    readonly escaped = new Set<string>();
    private readonly derived = new Map<string, string>();

    constructor(func: LLVMIRFunction)
    {
        for (const block of func.blocks)
            for (const instruction of block.instructions)
                if (instruction.kind === 'alloca')
                {
                    this.all.add(bare(instruction.result));
                    this.derived.set(bare(instruction.result), bare(instruction.result));
                }
        // (a block may come before the one that computes the address it uses)
        let known = 0;
        while (known !== this.derived.size)
        {
            known = this.derived.size;
            for (const block of func.blocks)
                for (const instruction of block.instructions)
                    this.derive(instruction);
        }
        for (const block of func.blocks)
            for (const instruction of block.instructions)
                this.findEscapes(instruction);
    }

    /** the slot `value` is an address in */
    of(value: LLVMIRValue): string | undefined
    {
        return value.kind === 'ssa' ? this.derived.get(bare(value.name)) : undefined;
    }

    /** whether `value` is the address of a whole slot, not of a part of it */
    isWhole(value: LLVMIRValue): boolean
    {
        return value.kind === 'ssa' && this.all.has(bare(value.name));
    }

    private derive(instruction: LLVMIRInstruction): void
    {
        const slot = instruction.kind === 'gep' ? this.of(instruction.ptr)
            : instruction.kind === 'cast' && instruction.op === 'bitcast' ? this.of(instruction.value)
                : undefined;
        if (slot !== undefined)
            this.derived.set(bare((instruction as { result: string }).result), slot);
    }

    private findEscapes(instruction: LLVMIRInstruction): void
    {
        if (instruction.kind === 'gep' || instruction.kind === 'cast' && instruction.op === 'bitcast')
            return;
        const followed = pointersOf(instruction);
        const record = instruction as unknown as Record<string, unknown>;
        for (const key of Object.keys(record))
            // (types are shared and hold no value names)
            if (key !== 'type' && key !== 'toType')
                this.escape(record[key], followed);
    }

    private escape(node: unknown, followed: LLVMIRValue[]): void
    {
        if (!node || typeof node !== 'object' || followed.includes(node as LLVMIRValue))
            return;
        if (Array.isArray(node))
        {
            for (const item of node)
                this.escape(item, followed);
            return;
        }
        const value = node as { kind?: string; name?: string; value?: unknown };
        if (value.kind === 'ssa')
        {
            const slot = this.of(node as LLVMIRValue);
            if (slot !== undefined)
                this.escaped.add(slot);
        }
        // the incoming value of a `phi`
        else if (value.kind === undefined)
            this.escape(value.value, followed);
    }
}
