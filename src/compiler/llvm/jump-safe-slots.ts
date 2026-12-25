/**
 * Keeps the locals of a function with a `try` in memory where a `throw` needs them. LLVM sees no path from a call that throws to the
 * code that catches (`setjmp` returns a second time), so it may keep a local in a register, drop a store it finds useless, or give the
 * catching code the value from before the `try`.
 *
 * The slots written while a handler is active and read after the jump are found here. An empty `asm` at the start of the function takes
 * the address of each: it adds no instruction of its own, but LLVM must then assume that any call it knows nothing about reads and writes
 * the slot. So the value is in memory at each call, the only place a throw comes from, and is read again after `setjmp`; between two calls
 * it may stay in a register, which a `volatile` slot may not (a loop without calls was 2.6 times slower).
 *
 * This holds as long as those calls stay unknown to LLVM: `setjmp`, `longjmp` and the runtime's functions that enter, leave and raise,
 * and so whatever may throw, must never be declared with an attribute that says what memory they touch (`memory(..)`, `readnone`,
 * `readonly`, ..), or that they always return (`willreturn`) or call nothing back (`nocallback`).
 *
 * What begins and ends a handler is marked on the calls (`handler`). In doubt a slot is kept. A value held in no
 * slot needs nothing: the catching code can only name what was computed before its `setjmp`. Nor does an object on the heap: `calloc` is
 * declared with 32 bit sizes, which is not the C function LLVM knows, so to LLVM its result may be any memory.
 */
import { llvmVoidType, type LLVMIRFunction, type LLVMIRInstruction, type LLVMIRModule } from '../../llvm-adapter/llvm-ir-ast.js';
import { bare, pointersOf, StackSlots } from './stack-slots.js';

/** a call that may throw, and the landing labels of the handlers it may go to */
interface Throw { at: number; landings: Set<string> }

/** the first thing a piece of code does with a slot: nothing before that sees it */
interface Access { at: number; reads: boolean }

/** the code from one label to the next */
interface Piece
{
    instructions: LLVMIRInstruction[];
    /** the labels control goes to at its end */
    next: string[];
    throws: Throw[];
    /** by slot: its first read, or the first store that replaces all of it */
    first: Map<string, Access>;
}

const separator = ' ';

/** (after `hoistAllocas`: the slots are made at the start of the function) */
export function keepSlotsAcrossJumps(module: LLVMIRModule): void
{
    const returningTwice = new Set<string>();
    for (const func of module.functions)
        if (func.attributes?.includes('returns_twice'))
            returningTwice.add(bare(func.name));
    if (!returningTwice.size)
        return;
    for (const func of module.functions)
        if (callsOneOf(func, returningTwice))
            keepSlots(func);
}

function callsOneOf(func: LLVMIRFunction, names: Set<string>): boolean
{
    for (const block of func.blocks)
        for (const instruction of block.instructions)
            if (instruction.kind === 'call' && instruction.func.kind === 'var' && names.has(bare(instruction.func.name)))
                return true;
    return false;
}

function keepSlots(func: LLVMIRFunction): void
{
    const slots = new StackSlots(func);
    if (!slots.all.size)
        return;
    const pieces = split(func);
    // by slot: the landing labels of the handlers active when it is written
    const written = new Map<string, Set<string>>();
    const understood = followHandlers(pieces, func.blocks[0]!.label, slots, written);
    const kept = new Set<string>();
    for (const slot of slots.all)
        if (!understood || slots.escaped.has(slot) || readAfterJump(slot, written.get(slot), pieces, slots))
            kept.add(slot);
    if (!kept.size)
        return;
    takeAddresses(func, kept);
}

/** the addresses of `kept` go to an `asm` each, right after the slots are made */
function takeAddresses(func: LLVMIRFunction, kept: Set<string>): void
{
    const entry = func.blocks[0]!;
    const taken: LLVMIRInstruction[] = [];
    let start = 0;
    entry.instructions.forEach((instruction, index) =>
    {
        if (instruction.kind !== 'alloca')
            return;
        start = index + 1;
        if (kept.has(bare(instruction.result)))
            taken.push({
                kind: 'inlineasm', asm: '', constraints: 'r,~{memory}', sideEffect: true, type: llvmVoidType,
                args: [{ kind: 'ssa', name: instruction.result, type: { kind: 'ptr', to: instruction.type } }],
            });
    });
    entry.instructions.splice(start, 0, ...taken);
}

/** the pieces of a function, by label; what follows a jump up to the next label never runs */
function split(func: LLVMIRFunction): Map<string, Piece>
{
    const pieces = new Map<string, Piece>();
    for (const block of func.blocks)
    {
        let piece: Piece | undefined = newPiece(pieces, block.label);
        for (const instruction of block.instructions)
        {
            if (instruction.kind === 'label')
            {
                // (code that runs into a label goes on there)
                piece?.next.push(instruction.text);
                piece = newPiece(pieces, instruction.text);
                continue;
            }
            if (!piece)
                continue;
            piece.instructions.push(instruction);
            const targets = targetsOf(instruction);
            if (targets)
            {
                for (const target of targets)
                    piece.next.push(target);
                piece = undefined;
            }
        }
    }
    return pieces;
}

function newPiece(pieces: Map<string, Piece>, label: string): Piece
{
    const piece: Piece = { instructions: [], next: [], throws: [], first: new Map() };
    pieces.set(label, piece);
    return piece;
}

/** where an instruction that ends a piece goes, `undefined` for one that does not end it */
function targetsOf(instruction: LLVMIRInstruction): string[] | undefined
{
    switch (instruction.kind)
    {
        case 'br':
            return [instruction.label];
        case 'condbr':
            return [instruction.thenLabel, instruction.elseLabel];
        case 'invoke':
            return [instruction.normalLabel, instruction.unwindLabel];
        case 'switch':
        {
            const labels = [instruction.defaultLabel];
            for (const entry of instruction.cases)
                labels.push(entry.label);
            return labels;
        }
        case 'ret':
        case 'unreachable':
        case 'resume':
            return [];
        default:
            return undefined;
    }
}

/**
 * Walks the function with the handlers active on the way (their landing labels, innermost last), once for each different way into a
 * piece. Fills the pieces' throws and first accesses, and `written`. False when the handlers do not add up.
 */
function followHandlers(pieces: Map<string, Piece>, entry: string, slots: StackSlots, written: Map<string, Set<string>>): boolean
{
    let handlers = 0;
    for (const piece of pieces.values())
        for (const instruction of piece.instructions)
            if (instruction.kind === 'call' && typeof instruction.handler === 'object')
                handlers++;

    const seen = new Set<string>();
    const waiting: { label: string; active: string[] }[] = [{ label: entry, active: [] }];
    while (waiting.length)
    {
        const { label, active } = waiting.pop()!;
        const way = label + separator + active.join(separator);
        if (seen.has(way))
            continue;
        seen.add(way);
        const piece = pieces.get(label);
        if (!piece || active.length > handlers)
            return false;
        const now = [...active];
        for (let at = 0; at < piece.instructions.length; at++)
        {
            const instruction = piece.instructions[at]!;
            noteAccess(instruction, at, piece, slots, now, written);
            if (instruction.kind !== 'call')
                continue;
            if (now.length)
            {
                const landing = now[now.length - 1]!;
                noteThrow(piece, at, landing);
                waiting.push({ label: landing, active: now.slice(0, -1) });
            }
            if (typeof instruction.handler === 'object')
                now.push(instruction.handler.enters);
            else if (instruction.handler === 'leaves' && now.pop() === undefined)
                return false;
        }
        for (const next of piece.next)
            // (the second return of `setjmp`: the handler is gone)
            waiting.push({ label: next, active: now.length && now[now.length - 1] === next ? now.slice(0, -1) : now });
    }
    return true;
}

function noteThrow(piece: Piece, at: number, landing: string): void
{
    const known = piece.throws.find(entry => entry.at === at);
    if (known)
        known.landings.add(landing);
    else
        piece.throws.push({ at, landings: new Set([landing]) });
}

function noteAccess(instruction: LLVMIRInstruction, at: number, piece: Piece, slots: StackSlots, active: string[], written: Map<string, Set<string>>): void
{
    for (const pointer of pointersOf(instruction))
    {
        const slot = slots.of(pointer);
        if (slot === undefined)
            continue;
        const reads = instruction.kind === 'load' || instruction.kind === 'memcpy' && pointer === instruction.src;
        // (a store to a part of a slot leaves the rest to be read later)
        if (!piece.first.has(slot) && (reads || instruction.kind === 'store' && slots.isWhole(pointer)))
            piece.first.set(slot, { at, reads });
        if (reads || !active.length)
            continue;
        const landings = written.get(slot) ?? new Set<string>();
        for (const landing of active)
            landings.add(landing);
        written.set(slot, landings);
    }
}

/** whether what a slot holds at one of the `landings` may be read from there, before a store replaces it */
function readAfterJump(slot: string, landings: Set<string> | undefined, pieces: Map<string, Piece>, slots: StackSlots): boolean
{
    if (!landings || !slots.all.has(slot))
        return false;
    const seen = new Set<string>();
    const waiting = [...landings];
    while (waiting.length)
    {
        const label = waiting.pop()!;
        if (seen.has(label))
            continue;
        seen.add(label);
        const piece = pieces.get(label)!;
        const first = piece.first.get(slot);
        if (first?.reads)
            return true;
        for (const thrown of piece.throws)
            if (!first || thrown.at < first.at)
                for (const landing of thrown.landings)
                    waiting.push(landing);
        if (!first)
            for (const next of piece.next)
                waiting.push(next);
    }
    return false;
}
