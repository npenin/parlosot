/** Phase `emit`: the MIR of a program as the LLVM IR `rustc` gives LLVM in a debug build. */
import { createHash } from 'node:crypto';
import type {
    LLVMIRBasicBlock, LLVMIRBinaryOp, LLVMIRConstant, LLVMIRFunction, LLVMIRICmp, LLVMIRInstruction, LLVMIRModule, LLVMIRType, LLVMIRTypeType, LLVMIRValue,
} from '../../llvm-adapter/llvm-ir-ast.js';
import type { SourcePosition } from '../../parser/types.js';
import type { FunctionItem, StaticItem } from './ast.js';
import type { ConstantValue } from './check.js';
import type { Assignment, Callee, Local, MirFunction, Operand, Rvalue, Terminator } from './mir.js';
import type { Static } from './modules.js';
import { dominators, reachable, runnable, setByCall, successors } from './mir.js';
import type { MirBinary } from './operators.js';
import { RustPhaseRoot } from './phase.js';
import { addStart } from './start.js';
import { cratePath, functionSymbol } from './symbols.js';
import type { CrateOptions } from './syntax.js';
import type { Toolchain } from './toolchain.js';
import { bitsOf, isZeroSized, type RustType, wrap } from './types.js';

export const pointer: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
export const voidType: LLVMIRType = { kind: 'void' };
export const i1: LLVMIRType = { kind: 'i1' };
const target = ['"frame-pointer"="non-leaf"', '"probe-stack"="inline-asm"', '"target-cpu"="apple-m1"'];
/** the attributes of a function, after those of its own */
export const functionAttributes = (...own: string[]): string[] => [...own, 'uwtable', ...target];
export const entryAttributes = ['"frame-pointer"="non-leaf"', '"target-cpu"="apple-m1"'];

const integer = (bits: number): LLVMIRType => ({ kind: `i${bits}` } as LLVMIRType);
const valueType = (type: RustType): LLVMIRType =>
    isZeroSized(type) ? voidType : type.kind === 'float' ? { kind: type.bits === 32 ? 'float' : 'double' } : integer(bitsOf(type));
/** a `bool` is a byte in memory */
const memoryType = (type: RustType): LLVMIRType => type.kind === 'bool' ? integer(8) : valueType(type);
const alignOf = (type: RustType): number => Math.max(1, bitsOf(type) / 8 | 0);
const literal = (type: LLVMIRType, value: bigint): LLVMIRConstant => ({ kind: 'const-digits', digits: String(value), type });
const bool = (value: boolean): LLVMIRConstant => ({ kind: 'const-bool', value, type: i1 });

/** how an integer narrower than a register goes to a C function */
function extension(type: RustType): string[] | undefined
{
    return type.kind === 'bool' ? ['zeroext'] : type.kind === 'int' && type.bits < 32 ? [type.signed ? 'signext' : 'zeroext'] : undefined;
}

export class ModuleBuilder
{
    readonly module: LLVMIRModule;
    readonly crate: string;
    private readonly constants = new Map<string, LLVMIRValue>();
    private readonly declared = new Set<string>();
    private readonly anonymous: string;

    constructor(readonly toolchain: Toolchain, readonly source: string, readonly sourcePath: string, crateName: string)
    {
        this.crate = cratePath(crateName, toolchain.version);
        this.module = {
            kind: 'module', name: crateName, globals: [], functions: [],
            target: { dataLayout: 'e-m:o-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-n32:64-S128-Fn32', triple: 'arm64-apple-macosx11.0.0' },
            flags: [{ behavior: 8, name: 'PIC Level', value: 2 }, { behavior: 7, name: 'PIE Level', value: 2 }],
        };
        // LLVM names a constant that has no name after the functions the module exports
        this.anonymous = `anon.${createHash('md5').update(`${this.symbolOfStart}${functionSymbol(this.crate, 'main')}main`).digest('hex')}`;
    }

    get symbolOfStart(): string
    {
        return `_RINvNt${this.toolchain.std}2rt10lang_startuE${this.crate}`;
    }

    /** a private constant: equal ones are one */
    constant(value: LLVMIRConstant, align: number): LLVMIRValue
    {
        const key = JSON.stringify(value);
        let known = this.constants.get(key);
        if (!known)
        {
            const name = `${this.anonymous}.${this.constants.size}`;
            this.module.globals.push({ kind: 'global', name, type: value.type, value, isConst: true, linkage: 'private', unnamedAddr: true, align });
            this.constants.set(key, known = { kind: 'var', name, type: pointer });
        }
        return known;
    }

    /** where a panic says it happened (`core::panic::Location`) */
    location(at: SourcePosition): LLVMIRValue
    {
        // (in characters, from 1; the cursor counts the columns of the first line from 0)
        const column = [...this.source.slice(this.source.lastIndexOf('\n', at.offset! - 1) + 1, at.offset)].length + 1;
        const path = [...Buffer.from(this.sourcePath), 0];
        const file = this.constant(bytes(path), 1);
        const words = Buffer.alloc(16);
        words.writeBigUInt64LE(BigInt(path.length - 1));
        words.writeUInt32LE(at.line!, 8);
        words.writeUInt32LE(column, 12);
        return this.constant(packed(file, bytes([...words])), 8);
    }

    declare(name: string, returnType: LLVMIRType, parameters: { type: LLVMIRType; attributes?: string[] }[], attributes: string[] = [], returnAttributes?: string[]): LLVMIRValue & { kind: 'var' }
    {
        if (!this.declared.has(name))
        {
            this.declared.add(name);
            this.module.functions.push({
                kind: 'function', name, returnType, blocks: [], attributes, parameters: parameters.map((parameter, index) => ({ name: `p${index}`, ...parameter })),
                ...(returnAttributes ? { returnAttributes } : {}),
            });
        }
        return { kind: 'var', name, type: pointer };
    }
}

export function bytes(values: number[]): LLVMIRConstant
{
    return { kind: 'const-bytes', bytes: values, type: { kind: 'array', elementType: { kind: 'i8' }, count: values.length } };
}

export function packed(...fields: LLVMIRValue[]): LLVMIRConstant
{
    const type: LLVMIRTypeType = { kind: 'type', packed: true, fields: fields.map(field => field.type) };
    return { kind: 'const-struct', fields, type };
}

type Folded = bigint | number | boolean;
const constantOf = (value: LLVMIRValue): Folded | undefined =>
    value.kind === 'const-digits' ? BigInt(value.digits) : value.kind === 'const-bool' || value.kind === 'const-float' ? value.value : undefined;

/** `poison`, with another constant as the other operand */
const isPoison = (value: LLVMIRValue, other: Folded | undefined): boolean => value.kind === 'const-poison' && other !== undefined;

const comparisons: Partial<Record<MirBinary, string>> = { Eq: 'eq', Ne: 'ne', Lt: 'lt', Le: 'le', Gt: 'gt', Ge: 'ge' };
const compare = (mir: MirBinary, a: any, b: any): boolean =>
    mir === 'Eq' ? a === b : mir === 'Ne' ? a !== b : mir === 'Lt' ? a < b : mir === 'Le' ? a <= b : mir === 'Gt' ? a > b : a >= b;
const arithmetic: Partial<Record<MirBinary, string>> = { Add: 'add', Sub: 'sub', Mul: 'mul', BitAnd: 'and', BitOr: 'or', BitXor: 'xor', Shl: 'shl' };

/** writes one function; `LLVM`'s builder folds what it is given as constants, so this does too */
class FunctionEmitter
{
    private readonly function: LLVMIRFunction;
    private block: LLVMIRBasicBlock;
    private readonly labels = new Map<number, LLVMIRBasicBlock>();
    private readonly slots = new Map<Local, LLVMIRValue>();
    private readonly values = new Map<Local, LLVMIRValue[]>();
    private temporaries = 0;
    private readonly predecessors = new Map<number, number>();

    constructor(private readonly builder: ModuleBuilder, private readonly mir: MirFunction, isMain: boolean)
    {
        const { item } = mir;
        const start: LLVMIRBasicBlock = { kind: 'block', label: 'start', instructions: [] };
        this.block = start;
        this.function = {
            kind: 'function', name: item.symbol!, returnType: valueType(item.returnType), blocks: [start], unnamedAddr: true,
            ...(isMain ? { visibility: 'hidden' as const } : { linkage: 'internal' as const }),
            ...(item.returnType.kind === 'bool' ? { returnAttributes: ['zeroext'] } : {}),
            attributes: functionAttributes(...(item.returnType.kind === 'never' ? ['noreturn'] : []), ...(item.inline ? [item.inline === 'hint' ? 'inlinehint' : 'noinline'] : []),
                ...(item.cold ? ['cold'] : [])),
            parameters: item.parameters.flatMap((parameter, index) => isZeroSized(parameter.type) ? [] :
                [{ name: `a${index + 1}`, type: valueType(parameter.type), ...(parameter.type.kind === 'bool' ? { attributes: ['zeroext'] } : {}) }]),
        };
        builder.module.functions.push(this.function);
        this.labels.set(0, start);
    }

    private push(instruction: LLVMIRInstruction): void
    {
        this.block.instructions.push(instruction);
    }

    /** an instruction with a result */
    private result(type: LLVMIRType, instruction: (name: string) => LLVMIRInstruction): LLVMIRValue
    {
        const name = `t${this.temporaries++}`;
        this.push(instruction(name));
        return { kind: 'ssa', name, type };
    }

    emit(): void
    {
        const { blocks, locals, item } = this.mir;
        const order = reachable(blocks);
        for (const index of order)
            for (const next of successors(blocks[index]!))
                this.predecessors.set(next, (this.predecessors.get(next) ?? 0) + 1);
        const runs = runnable(blocks);
        const inMemory = this.memoryLocals(order, runs);
        const slot = (local: Local): void =>
        {
            const type = locals[local]!.type;
            const name = `l${local}`;
            // (each slot goes to the start of the function: they end up in reverse)
            this.function.blocks[0]!.instructions.unshift({ kind: 'alloca', result: name, type: memoryType(type), align: alignOf(type) });
            this.slots.set(local, { kind: 'ssa', name, type: { kind: 'ptr', to: memoryType(type) } });
        };
        const parameters = item.parameters.map((_, index) => index + 1);
        for (const local of parameters)
        {
            if (isZeroSized(locals[local]!.type))
                continue;
            const value: LLVMIRValue = { kind: 'ssa', name: `a${local}`, type: valueType(locals[local]!.type) };
            if (inMemory.has(local))
            {
                slot(local);
                this.write(local, value);
            }
            else
                this.values.set(local, [value]);
        }
        for (let local = 0; local < locals.length; local++)
            if (inMemory.has(local) && !parameters.includes(local))
                slot(local);
        const done = new Set<number>();
        for (const first of runs)
        {
            if (done.has(first))
                continue;
            this.block = this.label(first);
            for (let next: number | undefined = first; next !== undefined;)
            {
                done.add(next);
                for (const statement of blocks[next]!.statements)
                    this.assign(statement);
                next = this.terminate(blocks[next]!.end!);
            }
        }
        for (const index of order)
            if (!runs.includes(index))
                this.label(index).instructions.push({ kind: 'unreachable' });
    }

    /** the locals that need memory: assigned more than once, or read where their only assignment may not have run */
    private memoryLocals(order: number[], runs: number[]): Set<Local>
    {
        const { blocks, locals, item } = this.mir;
        const definitions = new Map<Local, { block: number; count: number }>();
        const define = (local: Local, block: number): void =>
        {
            if (!isZeroSized(locals[local]!.type))
                definitions.set(local, { block, count: (definitions.get(local)?.count ?? 0) + 1 });
        };
        item.parameters.forEach((_, index) => define(index + 1, 0));
        const dominatorsOf = dominators(blocks, order);
        for (const index of runs)
        {
            for (const statement of blocks[index]!.statements)
                if (!statement.static)
                    define(statement.target, index);
            const end = blocks[index]!.end!;
            if (end.kind === 'call' && end.target !== undefined)
                define(end.result, setByCall(end, index, dominatorsOf));
        }
        const memory = new Set([...definitions].filter(([, { count }]) => count > 1).map(([local]) => local));
        const read = (value: Operand, block: number): void =>
        {
            if (value.kind === 'local' && !dominatorsOf.get(block)!.has(definitions.get(value.local)?.block ?? -1))
                memory.add(value.local);
        };
        for (const index of runs)
        {
            for (const { value } of blocks[index]!.statements)
                ('left' in value ? [value.left, value.right] : [value.operand]).forEach(operand => read(operand, index));
            const end = blocks[index]!.end!;
            if (end.kind === 'switch' || end.kind === 'assert')
                read(end.condition, index);
            else if (end.kind === 'call')
                end.args.forEach(operand => read(operand, index));
            else if (end.kind === 'return' && !isZeroSized(item.returnType))
                read({ kind: 'local', local: 0 }, index);
        }
        return new Set([...memory].filter(local => !isZeroSized(locals[local]!.type)));
    }

    /** the LLVM block of a MIR block: created, and so placed, when it is first named */
    private label(index: number): LLVMIRBasicBlock
    {
        let block = this.labels.get(index);
        if (!block)
            this.labels.set(index, block = this.append(`bb${index}`));
        return block;
    }

    private append(label: string): LLVMIRBasicBlock
    {
        const block: LLVMIRBasicBlock = { kind: 'block', label, instructions: [] };
        this.function.blocks.push(block);
        return block;
    }

    private staticSlot(item: StaticItem): LLVMIRValue
    {
        return { kind: 'var', name: item.symbol!, type: { kind: 'ptr', to: memoryType(item.type) } };
    }

    private write(local: Local, value: LLVMIRValue, item?: StaticItem): void
    {
        const type = item ? item.type : this.mir.locals[local]!.type;
        const slot = item ? this.staticSlot(item) : this.slots.get(local);
        if (!slot)
            this.values.set(local, [value]);
        else
            this.push({ kind: 'store', value: type.kind === 'bool' ? this.cast('zext', value, integer(8)) : value, ptr: slot, align: alignOf(type) });
    }

    private read(operand: Operand): LLVMIRValue
    {
        if (operand.kind === 'constant')
        {
            const { type, value } = operand;
            return typeof value === 'boolean' ? bool(value) : typeof value === 'number' ? { kind: 'const-float', value, type: valueType(type) } : literal(valueType(type), value);
        }
        const type = this.typeOf(operand);
        const slot = operand.kind === 'static' ? this.staticSlot(operand.item) : this.slots.get(operand.local);
        if (!slot)
            return this.values.get((operand as { local: Local }).local)![(operand as { field?: number }).field ?? 0]!;
        const value = this.result(memoryType(type), result => ({ kind: 'load', result, type: memoryType(type), ptr: slot, align: alignOf(type) }));
        return type.kind === 'bool' ? this.result(i1, result => ({ kind: 'cast', op: 'trunc', nuw: true, result, value, toType: i1 })) : value;
    }

    private typeOf(operand: Operand): RustType
    {
        return operand.kind === 'constant' ? operand.type : operand.kind === 'static' ? operand.item.type : this.mir.locals[operand.local]!.type;
    }

    private cast(op: 'zext' | 'sext' | 'trunc' | 'fpext' | 'fptrunc' | 'sitofp' | 'uitofp', value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue
    {
        const known = constantOf(value);
        if (known !== undefined)
        {
            if (toType.kind === 'float' || toType.kind === 'double')
            {
                const number = typeof known === 'bigint' && op === 'uitofp' ? Number(wrap(known, Number(value.type.kind.slice(1)), false)) : Number(known);
                return { kind: 'const-float', type: toType, value: toType.kind === 'float' ? Math.fround(number) : number };
            }
            const from = Number(value.type.kind.slice(1));
            const bits = Number(toType.kind.slice(1));
            return literal(toType, BigInt.asIntN(bits, op === 'sext' ? BigInt.asIntN(from, BigInt(known)) : BigInt.asUintN(from, BigInt(known))));
        }
        if (value.kind === 'const-poison')
            return { kind: 'const-poison', type: toType };
        return this.result(toType, result => ({ kind: 'cast', op, result, value, toType }));
    }

    private binary(op: LLVMIRBinaryOp['op'], left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue
    {
        const a = constantOf(left);
        const b = constantOf(right);
        if (a !== undefined && b !== undefined)
            return fold(op, a, b, left.type);
        if (isPoison(left, b) || isPoison(right, a))
            return { kind: 'const-poison', type: left.type };
        return this.result(left.type, result => ({ kind: 'binop', op, result, type: left.type, left, right }));
    }

    private compare(mir: MirBinary, type: RustType, left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue
    {
        const a = constantOf(left);
        const b = constantOf(right);
        if (a !== undefined && b !== undefined)
        {
            const signed = type.kind === 'int' && type.signed;
            const normal = (value: Folded): Folded => typeof value === 'bigint' ? wrap(value, bitsOf(type), signed) : value;
            return bool(compare(mir, normal(a), normal(b)));
        }
        if (isPoison(left, b) || isPoison(right, a))
            return { kind: 'const-poison', type: i1 };
        const name = comparisons[mir]!;
        if (type.kind === 'float')
            return this.result(i1, result => ({ kind: 'fcmp', result, type: left.type, left, right, cond: (mir === 'Ne' ? 'une' : `o${name}`) as 'une' }));
        const sign = mir === 'Eq' || mir === 'Ne' ? '' : type.kind === 'int' && type.signed ? 's' : 'u';
        return this.result(i1, result => ({ kind: 'icmp', result, type: left.type, left, right, cond: `${sign}${name}` as LLVMIRICmp['cond'] }));
    }

    private assign({ target, value, static: item }: Assignment): void
    {
        if (value.kind === 'checked')
            return void this.values.set(target, this.checked(value.operation, this.typeOf(value.left), this.read(value.left), this.read(value.right)));
        this.write(target, this.compute(value), item);
    }

    private compute(value: Rvalue): LLVMIRValue
    {
        if (value.kind === 'use')
            return this.read(value.operand);
        if ('left' in value)
            return this.operation(value.operation, this.typeOf(value.left), this.read(value.left), this.read(value.right));
        if (value.kind === 'address')
        {
            const i64 = integer(64);
            const address: LLVMIRValue = { kind: 'const-address', of: this.staticSlot((value.operand as { item: StaticItem }).item), type: i64 };
            return this.result(i1, result => ({ kind: 'icmp', result, type: i64, cond: 'eq', left: address, right: literal(i64, 0n) }));
        }
        const type = this.typeOf(value.operand);
        const operand = this.read(value.operand);
        if (value.kind === 'cast')
            return this.convert(operand, type, value.to);
        if (value.kind === 'not')
            return type.kind === 'bool' ? typeof constantOf(operand) === 'boolean' ? bool(!constantOf(operand)) : this.binary('xor', operand, bool(true))
                : this.binary('xor', operand, literal(operand.type, -1n));
        if (type.kind !== 'float')
            return this.binary('sub', literal(operand.type, 0n), operand);
        const known = constantOf(operand);
        return known !== undefined ? { kind: 'const-float', type: operand.type, value: -(known as number) } : this.result(operand.type, result => ({ kind: 'fneg', result, value: operand }));
    }

    private operation(mir: MirBinary, type: RustType, left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue
    {
        if (comparisons[mir])
            return this.compare(mir, type, left, right);
        if (type.kind === 'float')
            return this.binary(`f${mir.toLowerCase()}` as 'fadd', left, right);
        const signed = type.kind === 'int' && type.signed;
        if (mir === 'Shl' || mir === 'Shr')
        {
            const masked = this.binary('and', right, literal(right.type, BigInt(bitsOf(type) - 1)));
            const from = Number(right.type.kind.slice(1));
            const amount = from === bitsOf(type) ? masked : this.cast(from < bitsOf(type) ? 'zext' : 'trunc', masked, left.type);
            return this.binary(mir === 'Shl' ? 'shl' : signed ? 'ashr' : 'lshr', left, amount);
        }
        return this.binary((arithmetic[mir] ?? `${signed ? 's' : 'u'}${mir.toLowerCase()}`) as 'add', left, right);
    }

    /** the result of an operation and whether it overflowed */
    private checked(mir: MirBinary, type: RustType, left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue[]
    {
        const signed = type.kind === 'int' && type.signed;
        if (!signed && mir !== 'Mul')
        {
            const result = this.binary(arithmetic[mir] as 'add', left, right);
            return [result, mir === 'Add' ? this.compare('Lt', type, result, left) : this.compare('Lt', type, left, right)];
        }
        const pair: LLVMIRType = { kind: 'type', fields: [left.type, i1] };
        const intrinsic = this.builder.declare(`llvm.${signed ? 's' : 'u'}${arithmetic[mir]}.with.overflow.${left.type.kind}`, pair, [{ type: left.type }, { type: left.type }]);
        const aggregate = this.result(pair, result => ({ kind: 'call', result, type: pair, func: intrinsic, args: [left, right] }));
        return [left.type, i1].map((field, index) => this.result(field, result => ({ kind: 'extractvalue', result, aggregate, index })));
    }

    private convert(value: LLVMIRValue, from: RustType, to: RustType): LLVMIRValue
    {
        const type = valueType(to);
        const signed = from.kind === 'int' && from.signed;
        if (to.kind === 'float')
            return from.kind === 'float' ? from.bits === to.bits ? value : this.cast(from.bits < to.bits ? 'fpext' : 'fptrunc', value, type) : this.cast(signed ? 'sitofp' : 'uitofp', value, type);
        if (from.kind === 'float')
        {
            // (a value out of range becomes the nearest one, NaN becomes 0)
            const intrinsic = this.builder.declare(`llvm.fpto${to.kind === 'int' && to.signed ? 's' : 'u'}i.sat.${type.kind}.f${from.bits}`, type, [{ type: value.type }]);
            return this.result(type, result => ({ kind: 'call', result, type, func: intrinsic, args: [value] }));
        }
        const difference = bitsOf(to) - bitsOf(from);
        return difference === 0 ? value : this.cast(difference < 0 ? 'trunc' : signed ? 'sext' : 'zext', value, type);
    }

    /** ends the block; returns the MIR block that goes on in the same LLVM block, when there is one */
    private terminate(end: Terminator): number | undefined
    {
        /** goes on with a block only this one leads to */
        const proceed = (next: number): number | undefined =>
        {
            if (this.predecessors.get(next) === 1 && next !== 0)
                return next;
            this.push({ kind: 'br', label: this.label(next).label });
            return undefined;
        };
        switch (end.kind)
        {
            case 'goto':
                return proceed(end.target);
            case 'unreachable':
                this.push({ kind: 'unreachable' });
                return undefined;
            case 'return':
            {
                const { returnType } = this.mir.item;
                this.push(returnType.kind === 'never' ? { kind: 'unreachable' } : isZeroSized(returnType) ? { kind: 'ret' } : { kind: 'ret', value: this.read({ kind: 'local', local: 0 }) });
                return undefined;
            }
            case 'switch':
            {
                const condition = this.read(end.condition);
                const known = constantOf(condition);
                if (known !== undefined)
                {
                    this.push({ kind: 'br', label: this.label(known ? end.otherwise : end.zero).label });
                    return undefined;
                }
                const zero = this.label(end.zero).label;
                this.push({ kind: 'condbr', condition, thenLabel: this.label(end.otherwise).label, elseLabel: zero });
                return undefined;
            }
            case 'assert':
            {
                const condition = this.read(end.condition);
                if (constantOf(condition) === end.expected)
                    return proceed(end.target);
                const success = this.label(end.target).label;
                const panic = this.append(`panic${this.temporaries++}`);
                this.push({ kind: 'condbr', condition, thenLabel: end.expected ? success : panic.label, elseLabel: end.expected ? panic.label : success });
                this.block = panic;
                const location = this.builder.location(end.at);
                const parameter = ['align 8'];
                const isNull = end.panic === 'null_pointer_dereference';
                const func = this.builder.declare(functionSymbol(this.builder.toolchain.core, 'panicking', ...(isNull ? [`panic_${end.panic}`] : ['panic_const', `panic_const_${end.panic}`])), voidType,
                    [{ type: pointer, attributes: parameter }], functionAttributes('cold', 'noinline', 'noreturn', ...(isNull ? ['minsize', 'nounwind', 'optsize'] : [])));
                this.push({ kind: 'call', type: voidType, func, args: [location], argAttributes: [parameter], attributes: ['noreturn', ...(isNull ? ['nounwind'] : [])] });
                this.push({ kind: 'unreachable' });
                return undefined;
            }
            case 'call':
                this.call(end.callee, end.args, end.result, end.target === undefined);
                if (end.target !== undefined)
                    return proceed(end.target);
                this.push({ kind: 'unreachable' });
                return undefined;
        }
    }

    private call(callee: Callee, operands: Operand[], target: Local, diverges: boolean): void
    {
        const foreign = callee.kind === 'function' && !callee.item.body;
        const returns = callee.kind === 'function' ? callee.item.returnType : callee.returnType;
        const type = valueType(returns);
        const passed = operands.filter(operand => !isZeroSized(this.typeOf(operand)));
        const args = passed.map(operand => this.read(operand));
        const attributesOf = (of: RustType): string[] | undefined => foreign ? extension(of) : of.kind === 'bool' ? ['zeroext'] : undefined;
        const argAttributes = passed.map(operand => attributesOf(this.typeOf(operand)));
        const returnAttributes = attributesOf(returns);
        const name = callee.kind === 'library' ? functionSymbol(this.builder.toolchain.std, ...callee.path.slice(1)) : callee.item.symbol!;
        // (a function of the crate is defined in this module: nothing to declare)
        const func: LLVMIRValue & { kind: 'var' } = callee.kind === 'function' && !foreign ? { kind: 'var', name, type: pointer }
            : this.builder.declare(name, type, args.map((arg, index) => ({ type: arg.type, ...(argAttributes[index] ? { attributes: argAttributes[index] } : {}) })),
                functionAttributes(foreign ? 'nounwind' : 'noreturn'), returnAttributes);
        const attributes = [...(diverges ? ['noreturn'] : []), ...(foreign ? ['nounwind'] : [])];
        const result = `t${this.temporaries++}`;
        this.push({ kind: 'call', type, func, args, argAttributes, attributes, ...(returnAttributes ? { returnAttributes } : {}), ...(isZeroSized(returns) ? {} : { result }) });
        if (!isZeroSized(returns))
            this.write(target, { kind: 'ssa', name: result, type });
    }
}

/** an operation on constants, as LLVM folds it: a division it does not define gives `poison` */
function fold(op: LLVMIRBinaryOp['op'], left: Folded, right: Folded, type: LLVMIRType): LLVMIRConstant
{
    if (typeof left === 'number' && typeof right === 'number')
    {
        const value = op === 'fadd' ? left + right : op === 'fsub' ? left - right : op === 'fmul' ? left * right : op === 'fdiv' ? left / right : left % right;
        return { kind: 'const-float', type, value: type.kind === 'float' ? Math.fround(value) : value };
    }
    if (typeof left === 'boolean' && typeof right === 'boolean')
        return bool(op === 'and' ? left && right : op === 'or' ? left || right : left !== right);
    const bits = Number(type.kind.slice(1));
    const [a, b] = [left as bigint, right as bigint];
    const [x, y] = [BigInt.asUintN(bits, a), BigInt.asUintN(bits, b)];
    const [s, t] = [BigInt.asIntN(bits, a), BigInt.asIntN(bits, b)];
    if ((op === 'udiv' || op === 'urem' || op === 'sdiv' || op === 'srem') && (y === 0n || t === -1n && s === -(1n << BigInt(bits - 1)) && op[0] === 's'))
        return { kind: 'const-poison', type };
    const value = op === 'add' ? a + b : op === 'sub' ? a - b : op === 'mul' ? a * b : op === 'and' ? x & y : op === 'or' ? x | y : op === 'xor' ? x ^ y
        : op === 'shl' ? x << y : op === 'lshr' ? x >> y : op === 'ashr' ? s >> y : op === 'udiv' ? x / y : op === 'urem' ? x % y : op === 'sdiv' ? s / t : s % t;
    return literal(type, BigInt.asIntN(bits, value));
}

/** the bytes of a static */
function initialValue(type: RustType, value: ConstantValue): { type: LLVMIRType; value: LLVMIRConstant }
{
    const size = alignOf(type);
    const buffer = Buffer.alloc(16);
    if (typeof value === 'number')
        type.kind === 'float' && type.bits === 32 ? buffer.writeFloatLE(value) : buffer.writeDoubleLE(value);
    else
    {
        const bits = BigInt.asUintN(128, BigInt(value));
        buffer.writeBigUInt64LE(bits & 0xffffffffffffffffn);
        buffer.writeBigUInt64LE(bits >> 64n, 8);
    }
    const initial = bytes([...buffer.subarray(0, size)]);
    return { type: initial.type, value: initial };
}

/** the functions `main` reaches, each once */
function usedFunctions(functions: MirFunction[], main: FunctionItem): MirFunction[]
{
    const byItem = new Map<unknown, MirFunction>(functions.map(mir => [mir.item, mir]));
    const used = new Set<MirFunction>();
    const waiting = functions.filter(mir => mir.item === main);
    while (waiting.length)
    {
        const mir = waiting.pop()!;
        if (used.has(mir))
            continue;
        used.add(mir);
        for (const index of runnable(mir.blocks))
        {
            const end = mir.blocks[index]!.end!;
            const next = end.kind === 'call' && end.callee.kind === 'function' && byItem.get(end.callee.item);
            if (next)
                waiting.push(next);
        }
    }
    return [...used];
}

export interface RustOptions
{
    toolchain: Toolchain;
    source: string;
    /** as given on the command line: panics show it */
    sourcePath: string;
    crateName: string;
    crate: CrateOptions;
}

export const emitPlugins = (options: RustOptions): object[] => [
    new RustPhaseRoot('emit', () => new ModuleBuilder(options.toolchain, options.source, options.sourcePath, options.crateName)),
    {
        can_emit: (node: any): boolean => node.statementKind === 'rust-mir',
        emit(node: { functions: MirFunction[]; statics: Static[]; main?: FunctionItem }, context: any)
        {
            const builder = context.state as ModuleBuilder;
            const { main } = node;
            // (a library: nothing is written for it yet)
            if (!main)
                return context.pass(builder.module);
            const items = new Map(usedFunctions(node.functions, main).map(mir => [mir.item.symbol!, () => new FunctionEmitter(builder, mir, mir.item === main).emit()]));
            for (const { item, value } of node.statics)
                items.set(item.symbol!, () => void builder.module.globals.push({
                    kind: 'global', name: item.symbol!, isConst: !item.mutable, linkage: 'internal', align: alignOf(item.type), ...initialValue(item.type, value!),
                }));
            addStart(builder, items);
            // the functions of a program are written in the order of their symbols
            for (const name of [...items.keys()].sort((a, b) => a < b ? -1 : 1))
                items.get(name)!();
            return context.pass(builder.module);
        },
    },
];
