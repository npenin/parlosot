/** Phase `emit`: the MIR of a program as the LLVM IR `rustc` gives LLVM in a debug build. */
import { createHash } from 'node:crypto';
import type {
    LLVMIRBasicBlock, LLVMIRBinaryOp, LLVMIRConstant, LLVMIRFunction, LLVMIRGlobal, LLVMIRICmp, LLVMIRInstruction, LLVMIRModule, LLVMIRType, LLVMIRTypeType, LLVMIRValue,
} from '../../llvm-adapter/llvm-ir-ast.js';
import type { SourcePosition } from '../../parser/types.js';
import type { FunctionItem, StaticItem } from './ast.js';
import type { ConstantValue } from './check.js';
import { alignAt, fieldTypes, isZeroSized, layoutOf, passing } from './layout.js';
import type { Assignment, Callee, Local, MirFunction, Operand, Place, Rvalue, Terminator } from './mir.js';
import type { Static } from './modules.js';
import { dominators, operandsOf, placeType, reachable, runnable, setByCall, successors, typeOf } from './mir.js';
import type { MirBinary } from './operators.js';
import { RustPhaseRoot } from './phase.js';
import { addStart } from './start.js';
import { cratePath, functionSymbol } from './symbols.js';
import type { CrateOptions } from './syntax.js';
import type { Toolchain } from './toolchain.js';
import { bitsOf, type RustType, wrap } from './types.js';

export const pointer: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
export const voidType: LLVMIRType = { kind: 'void' };
export const i1: LLVMIRType = { kind: 'i1' };
const target = ['"frame-pointer"="non-leaf"', '"probe-stack"="inline-asm"', '"target-cpu"="apple-m1"'];
/** the attributes of a function, after those of its own */
export const functionAttributes = (...own: string[]): string[] => [...own, 'uwtable', ...target];
export const entryAttributes = ['"frame-pointer"="non-leaf"', '"target-cpu"="apple-m1"'];

const integer = (bits: number): LLVMIRType => ({ kind: `i${bits}` } as LLVMIRType);
/** the type of a scalar */
const valueType = (type: RustType): LLVMIRType =>
    isZeroSized(type) ? voidType : type.kind === 'float' ? { kind: type.bits === 32 ? 'float' : 'double' } : integer(bitsOf(type));
/** a `bool` is a byte in memory */
const memoryType = (type: RustType): LLVMIRType => type.kind === 'bool' ? integer(8) : valueType(type);
const byteArray = (count: number): LLVMIRType => ({ kind: 'array', elementType: integer(8), count });
/** what a slot for a value is made of */
const slotType = (type: RustType): LLVMIRType => type.kind === 'struct' || type.kind === 'tuple' ? byteArray(layoutOf(type).size) : memoryType(type);
const pairType = (scalars: RustType[]): LLVMIRType => ({ kind: 'type', fields: scalars.map(valueType) });

/** what a function returns, for LLVM */
function returnedType(type: RustType): LLVMIRType
{
    const { size, scalars } = layoutOf(type);
    switch (passing(type, true))
    {
        case 'direct': return valueType(scalars![0]!);
        case 'pair': return pairType(scalars!);
        case 'integer': return integer(size * 8);
        default: return voidType;
    }
}

/** the attributes of the pointer to where the result goes */
const resultAttributes = (type: RustType): string[] => [`sret([${layoutOf(type).size} x i8])`, `align ${layoutOf(type).align}`];
const flag = (type: RustType): string[] | undefined => type.kind === 'bool' ? ['zeroext'] : undefined;

/** what a value is for LLVM, as a parameter */
function parameterTypes(type: RustType): { type: LLVMIRType; attributes?: string[] }[]
{
    const { size, align, scalars } = layoutOf(type);
    switch (passing(type))
    {
        case 'ignored': return [];
        case 'integer': return [{ type: integer(size * 8) }];
        case 'indirect': return [{ type: pointer, attributes: [`align ${align}`] }];
        default: return scalars!.map(scalar => ({ type: valueType(scalar), ...(flag(scalar) ? { attributes: flag(scalar)! } : {}) }));
    }
}

/** the slot an integer goes through: as large as it is aligned */
function integerSlot(type: RustType): { size: number; align: number }
{
    const { size } = layoutOf(type);
    const align = 2 ** Math.ceil(Math.log2(size));
    return { size: align, align };
}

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
    private readonly constants = new Map<string, LLVMIRGlobal>();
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
            known = {
                kind: 'global', name: `${this.anonymous}.${this.constants.size}`, type: value.type, value, isConst: true, linkage: 'private', unnamedAddr: true, align,
            };
            this.module.globals.push(known);
            this.constants.set(key, known);
        }
        known.align = Math.max(known.align!, align);
        return { kind: 'var', name: known.name, type: pointer };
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

/** where something is in memory */
interface Address { ptr: LLVMIRValue; align: number }
/** a value: its scalars (none when it has no size), or, when it is not one or two scalars, where it is */
type Held = LLVMIRValue[] | Address;
const inMemory = (value: Held): value is Address => !Array.isArray(value);

/** writes one function; `LLVM`'s builder folds what it is given as constants, so this does too */
class FunctionEmitter
{
    private readonly function: LLVMIRFunction;
    private block: LLVMIRBasicBlock;
    private readonly labels = new Map<number, LLVMIRBasicBlock>();
    private readonly slots = new Map<Local, Address>();
    private readonly values = new Map<Local, LLVMIRValue[]>();
    private temporaries = 0;
    private readonly predecessors = new Map<number, number>();

    constructor(private readonly builder: ModuleBuilder, private readonly mir: MirFunction, isMain: boolean)
    {
        const { item } = mir;
        const start: LLVMIRBasicBlock = { kind: 'block', label: 'start', instructions: [] };
        this.block = start;
        this.function = {
            kind: 'function', name: item.symbol!, returnType: returnedType(item.returnType), blocks: [start], unnamedAddr: true,
            ...(isMain ? { visibility: 'hidden' as const } : { linkage: 'internal' as const }),
            ...this.returnAttributes(item.returnType, false),
            attributes: functionAttributes(...(item.returnType.kind === 'never' ? ['noreturn'] : []), ...(item.inline ? [item.inline === 'hint' ? 'inlinehint' : 'noinline'] : []),
                ...(item.cold ? ['cold'] : [])),
            parameters: [
                ...(passing(item.returnType, true) === 'indirect' ? [{ name: 'result', type: pointer, attributes: resultAttributes(item.returnType) }] : []),
                ...item.parameters.flatMap(({ type }, index) => parameterTypes(type).map((parameter, part) => ({ name: `a${index + 1}.${part}`, ...parameter }))),
            ],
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

    /** of a result that is one scalar */
    private returnAttributes(type: RustType, foreign: boolean): { returnAttributes?: string[] }
    {
        const { scalars } = layoutOf(type);
        const attributes = scalars?.length === 1 ? foreign ? extension(scalars[0]!) : flag(scalars[0]!) : undefined;
        return attributes ? { returnAttributes: attributes } : {};
    }

    /** memory for a value (each slot goes to the start of the function: they end up in reverse) */
    private slot(type: LLVMIRType, align: number, name = `s${this.temporaries++}`): Address
    {
        this.function.blocks[0]!.instructions.unshift({ kind: 'alloca', result: name, type, align });
        return { ptr: { kind: 'ssa', name, type: pointer }, align };
    }

    private slotFor(type: RustType): Address
    {
        return this.slot(slotType(type), layoutOf(type).align);
    }

    private copy(to: Address, from: Address, size: number): void
    {
        const [i64, isVolatile] = [integer(64), i1];
        const func = this.builder.declare('llvm.memcpy.p0.p0.i64', voidType, [{ type: pointer }, { type: pointer }, { type: i64 }, { type: isVolatile, attributes: ['immarg'] }]);
        this.push({
            kind: 'call', type: voidType, func, args: [to.ptr, from.ptr, literal(i64, BigInt(size)), bool(false)], argAttributes: [[`align ${to.align}`], [`align ${from.align}`]],
        });
    }

    /** `offset` bytes after an address, in the same object */
    private at({ ptr, align }: Address, offset: number): Address
    {
        if (!offset)
            return { ptr, align };
        const to = ptr.kind === 'var' ? { kind: 'const-offset' as const, of: ptr, offset, type: pointer }
            : ptr.kind === 'const-offset' ? { ...ptr, offset: ptr.offset + offset }
                : this.result(pointer, result => ({ kind: 'gep', result, type: integer(8), ptr, indices: [literal(integer(64), BigInt(offset))], inbounds: true }));
        return { ptr: to, align: alignAt(align, offset) };
    }

    private store(type: RustType, value: Held, to: Address): void
    {
        const { size, scalars, second } = layoutOf(type);
        if (!size)
            return;
        if (inMemory(value))
            return this.copy(to, value, size);
        value.forEach((part, index) =>
        {
            const { ptr, align } = this.at(to, index ? second! : 0);
            this.push({ kind: 'store', value: scalars![index]!.kind === 'bool' ? this.cast('zext', part, integer(8)) : part, ptr, align });
        });
    }

    private load(type: RustType, from: Address): Held
    {
        const { scalars, second } = layoutOf(type);
        return scalars ? scalars.map((scalar, index) =>
        {
            const { ptr, align } = this.at(from, index ? second! : 0);
            const value = this.result(memoryType(scalar), result => ({ kind: 'load', result, type: memoryType(scalar), ptr, align }));
            return scalar.kind === 'bool' ? this.result(i1, result => ({ kind: 'cast', op: 'trunc', nuw: true, result, value, toType: i1 })) : value;
        }) : from;
    }

    /** where a place is, unless it is a value that has no place in memory */
    private address(place: Place): Address | undefined
    {
        let type = place.kind === 'static' ? place.item.type : this.mir.locals[place.local]!.type;
        let address = place.kind === 'static' ? this.staticSlot(place.item) : this.slots.get(place.local);
        for (const field of address ? place.path ?? [] : [])
        {
            address = this.at(address!, layoutOf(type).offsets[field]!);
            type = fieldTypes(type)[field]!;
        }
        return address;
    }

    /** an integer with the bytes of a value */
    private asInteger(type: RustType, from: Address): LLVMIRValue
    {
        const { size, align } = integerSlot(type);
        const scratch = this.slot(byteArray(size), align);
        this.copy(scratch, from, layoutOf(type).size);
        return this.result(integer(layoutOf(type).size * 8), result => ({ kind: 'load', result, type: integer(layoutOf(type).size * 8), ptr: scratch.ptr, align }));
    }

    private storeInteger(type: RustType, value: LLVMIRValue, to: Address): void
    {
        const { size, align } = integerSlot(type);
        const scratch = this.slot(byteArray(size), align);
        this.push({ kind: 'store', value, ptr: scratch.ptr, align });
        this.copy(to, scratch, layoutOf(type).size);
    }

    emit(): void
    {
        const { blocks, locals, item } = this.mir;
        const order = reachable(blocks);
        for (const index of order)
            for (const next of successors(blocks[index]!))
                this.predecessors.set(next, (this.predecessors.get(next) ?? 0) + 1);
        const runs = runnable(blocks);
        const kept = this.memoryLocals(order, runs);
        const parameters = item.parameters.map((_, index) => index + 1);
        for (const local of parameters)
        {
            const { type } = locals[local]!;
            const parts: LLVMIRValue[] = parameterTypes(type).map((part, index) => ({ kind: 'ssa', name: `a${local}.${index}`, type: part.type }));
            const way = passing(type);
            if (!kept.has(local))
                this.values.set(local, parts);
            else if (way === 'indirect')
                this.slots.set(local, { ptr: parts[0]!, align: layoutOf(type).align });
            else
            {
                const slot = this.slot(slotType(type), layoutOf(type).align, `l${local}`);
                this.slots.set(local, slot);
                if (way === 'integer')
                    this.storeInteger(type, parts[0]!, slot);
                else
                    this.store(type, parts, slot);
            }
        }
        for (let local = 0; local < locals.length; local++)
        {
            const { type } = locals[local]!;
            const { align } = layoutOf(type);
            const way = local === 0 ? passing(type, true) : undefined;
            if (way === 'indirect')
                this.slots.set(0, { ptr: { kind: 'ssa', name: 'result', type: pointer }, align });
            else if (way === 'integer')
                this.slots.set(0, this.slot(byteArray(integerSlot(type).size), align, 'l0'));
            else if (kept.has(local) && !parameters.includes(local))
                this.slots.set(local, this.slot(slotType(type), align, `l${local}`));
        }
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
        /** those with a field that is assigned on its own */
        const parts = new Set<Local>();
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
                if (statement.path)
                    parts.add(statement.target);
                else if (!statement.static)
                    define(statement.target, index);
            const end = blocks[index]!.end!;
            if (end.kind === 'call' && end.target !== undefined)
                define(end.result, setByCall(end, index, dominatorsOf));
        }
        const memory = new Set([...definitions].filter(([local, { count }]) => count > 1 || !layoutOf(locals[local]!.type).scalars).map(([local]) => local).concat([...parts]));
        const read = (value: Operand, block: number): void =>
        {
            if (value.kind === 'local' && !dominatorsOf.get(block)!.has(definitions.get(value.local)?.block ?? -1))
                memory.add(value.local);
        };
        for (const index of runs)
        {
            for (const { value } of blocks[index]!.statements)
                operandsOf(value).forEach(operand => read(operand, index));
            const end = blocks[index]!.end!;
            if (end.kind === 'switch' || end.kind === 'assert')
                read(end.condition, index);
            else if (end.kind === 'call')
                end.args.forEach(operand => read(operand, index));
            else if (end.kind === 'return' && !isZeroSized(item.returnType))
                read({ kind: 'local', local: 0 }, index);
        }
        return new Set([...memory].filter(local => local >= 0 && !isZeroSized(locals[local]!.type)));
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

    private staticSlot(item: StaticItem): Address
    {
        return { ptr: { kind: 'var', name: item.symbol!, type: pointer }, align: layoutOf(item.type).align };
    }

    private write(local: Local, value: Held): void
    {
        const slot = this.slots.get(local);
        if (slot)
            this.store(this.mir.locals[local]!.type, value, slot);
        else
            this.values.set(local, value as LLVMIRValue[]);
    }

    private held(operand: Operand): Held
    {
        const type = this.typeOf(operand);
        const { size, align, scalars } = layoutOf(type);
        if (operand.kind === 'constant')
            return !size ? [] : scalars ? leaves(type, operand.value).map(leaf => scalarConstant(leaf.type, leaf.value))
                : { ptr: this.builder.constant(initialValue(type, operand.value), align), align };
        const address = this.address(operand);
        if (address)
            return this.load(type, address);
        const { local, field, path } = operand as Operand & { kind: 'local' };
        let parts = this.values.get(local) ?? [];
        if (field !== undefined)
            return [parts[field]!];
        let of = this.mir.locals[local]!.type;
        for (const index of path ?? [])
        {
            const { size: whole, offsets } = layoutOf(of);
            of = fieldTypes(of)[index]!;
            if (!isZeroSized(of) && layoutOf(of).size !== whole)
                parts = [parts[offsets[index] ? 1 : 0]!];
        }
        return size ? parts : [];
    }

    /** the value of an operand that is one scalar */
    private read(operand: Operand): LLVMIRValue
    {
        return (this.held(operand) as LLVMIRValue[])[0]!;
    }

    private typeOf(operand: Operand): RustType
    {
        return typeOf(operand, this.mir.locals);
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

    private assign({ target, value, static: item, path }: Assignment): void
    {
        if (value.kind === 'checked')
            return void this.values.set(target, this.checked(value.operation, this.typeOf(value.left), this.read(value.left), this.read(value.right)));
        const type = placeType(item ? item.type : this.mir.locals[target]!.type, path);
        const at = this.address({ ...(item ? { kind: 'static', item } : { kind: 'local', local: target }), ...(path ? { path } : {}) });
        if (value.kind !== 'aggregate')
        {
            const result = value.kind === 'use' ? this.held(value.operand) : [this.compute(value)];
            return at ? this.store(type, result, at) : void this.values.set(target, result as LLVMIRValue[]);
        }
        const { offsets } = layoutOf(type);
        const types = fieldTypes(type);
        if (at)
            return value.operands.forEach((operand, index) =>
            {
                if (!isZeroSized(types[index]!))
                    this.store(types[index]!, this.held(operand), this.at(at, offsets[index]!));
            });
        const parts = value.operands.map((operand, index) => ({ held: isZeroSized(types[index]!) ? [] : this.held(operand) as LLVMIRValue[], offset: offsets[index]! }));
        this.values.set(target, parts.sort((a, b) => a.offset - b.offset).flatMap(part => part.held));
    }

    private compute(value: Exclude<Rvalue, { kind: 'use' | 'aggregate' }>): LLVMIRValue
    {
        if ('left' in value)
            return this.operation(value.operation, this.typeOf(value.left), this.read(value.left), this.read(value.right));
        if (value.kind === 'address')
        {
            const i64 = integer(64);
            const address: LLVMIRValue = { kind: 'const-address', of: this.staticSlot((value.operand as { item: StaticItem }).item).ptr, type: i64 };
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
                const way = passing(returnType, true);
                if (returnType.kind === 'never')
                    this.push({ kind: 'unreachable' });
                else if (way === 'ignored' || way === 'indirect')
                    this.push({ kind: 'ret' });
                else if (way === 'integer')
                {
                    const type = returnedType(returnType);
                    const { ptr, align } = this.slots.get(0)!;
                    this.push({ kind: 'ret', value: this.result(type, result => ({ kind: 'load', result, type, ptr, align })) });
                }
                else
                    this.push({ kind: 'ret', value: this.together(returnType, this.held({ kind: 'local', local: 0 }) as LLVMIRValue[]) });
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

    /** a scalar, or two as one value */
    private together(type: RustType, parts: LLVMIRValue[]): LLVMIRValue
    {
        if (parts.length === 1)
            return parts[0]!;
        const pair = pairType(layoutOf(type).scalars!);
        return parts.reduce<LLVMIRValue>((aggregate, value, index) => this.result(pair, result => ({ kind: 'insertvalue', result, aggregate, value, index })),
            { kind: 'const-poison', type: pair });
    }

    private call(callee: Callee, operands: Operand[], target: Local, diverges: boolean): void
    {
        const foreign = callee.kind === 'function' && !callee.item.body;
        const returns = callee.kind === 'function' ? callee.item.returnType : callee.returnType;
        const way = passing(returns, true);
        const type = returnedType(returns);
        const args: { value: LLVMIRValue; attributes?: string[] | undefined }[] = [];
        let into = way === 'indirect' ? this.slots.get(target) : undefined;
        const temporary = way === 'indirect' && !into;
        if (temporary)
            into = this.slotFor(returns);
        if (into)
            args.push({ value: into.ptr, attributes: resultAttributes(returns) });
        for (const operand of operands)
        {
            const of = this.typeOf(operand);
            const { scalars } = layoutOf(of);
            const mode = passing(of);
            if (mode === 'ignored')
                continue;
            const value = this.held(operand);
            if (mode === 'direct' || mode === 'pair')
            {
                (value as LLVMIRValue[]).forEach((part, index) => args.push({ value: part, attributes: foreign ? extension(scalars![index]!) : flag(scalars![index]!) }));
                continue;
            }
            let from = value as Address;
            // (the function owns the memory it is given: only a value nothing else reads is not copied)
            if (mode === 'indirect' && !(operand.kind !== 'constant' && operand.move))
            {
                from = this.slotFor(of);
                this.store(of, value, from);
            }
            args.push(mode === 'integer' ? { value: this.asInteger(of, from) } : { value: from.ptr, attributes: parameterTypes(of)[0]!.attributes });
        }
        const argAttributes = args.map(arg => arg.attributes);
        const returned = this.returnAttributes(returns, foreign);
        const name = callee.kind === 'library' ? functionSymbol(this.builder.toolchain.std, ...callee.path.slice(1)) : callee.item.symbol!;
        // (a function of the crate is defined in this module: nothing to declare)
        const func: LLVMIRValue & { kind: 'var' } = callee.kind === 'function' && !foreign ? { kind: 'var', name, type: pointer }
            : this.builder.declare(name, type, args.map(({ value, attributes }) => ({ type: value.type, ...(attributes ? { attributes } : {}) })),
                functionAttributes(foreign ? 'nounwind' : 'noreturn'), returned.returnAttributes);
        const attributes = [...(diverges ? ['noreturn'] : []), ...(foreign ? ['nounwind'] : [])];
        const result = `t${this.temporaries++}`;
        this.push({ kind: 'call', type, func, args: args.map(arg => arg.value), argAttributes, attributes, ...returned, ...(type.kind === 'void' ? {} : { result }) });
        const value: LLVMIRValue = { kind: 'ssa', name: result, type };
        if (temporary)
            this.write(target, this.load(returns, into!));
        else if (way === 'integer')
            this.storeInteger(returns, value, this.slots.get(target)!);
        else if (way === 'direct')
            this.write(target, [value]);
        else if (way === 'pair')
            this.write(target, layoutOf(returns).scalars!.map((scalar, index) =>
                this.result(valueType(scalar), part => ({ kind: 'extractvalue', result: part, aggregate: value, index }))));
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

const scalarConstant = (type: RustType, value: ConstantValue): LLVMIRValue =>
    typeof value === 'boolean' ? bool(value) : typeof value === 'number' ? { kind: 'const-float', value, type: valueType(type) } : literal(valueType(type), value as bigint);

/** the scalars of a constant, as they are in memory */
function leaves(type: RustType, value: ConstantValue, offset = 0): { type: RustType; value: ConstantValue; offset: number }[]
{
    const { size, offsets } = layoutOf(type);
    if (!size)
        return [];
    return !Array.isArray(value) ? [{ type, value, offset }]
        : fieldTypes(type).flatMap((field, index) => leaves(field, value[index]!, offset + offsets[index]!)).sort((a, b) => a.offset - b.offset);
}

/** the bytes of a constant or static; those between its fields have no value */
function initialValue(type: RustType, value: ConstantValue): LLVMIRConstant
{
    const buffer = Buffer.alloc(layoutOf(type).size);
    const known = new Uint8Array(buffer.length);
    for (const leaf of leaves(type, value))
    {
        const { size } = layoutOf(leaf.type);
        if (typeof leaf.value === 'number')
            size === 4 ? buffer.writeFloatLE(leaf.value, leaf.offset) : buffer.writeDoubleLE(leaf.value, leaf.offset);
        else
            for (let index = 0, bits = BigInt.asUintN(size * 8, BigInt(leaf.value as bigint)); index < size; index++, bits >>= 8n)
                buffer[leaf.offset + index] = Number(bits & 255n);
        known.fill(1, leaf.offset, leaf.offset + size);
    }
    const chunks: LLVMIRConstant[] = [];
    for (let start = 0, end = 0; start < buffer.length; start = end)
    {
        while (end < buffer.length && known[end] === known[start])
            end++;
        chunks.push(known[start] ? bytes([...buffer.subarray(start, end)]) : { kind: 'const-undef', type: byteArray(end - start) });
    }
    // (with many holes, `rustc` writes them as zeros)
    return chunks.length === 1 ? chunks[0]! : chunks.length > 16 ? bytes([...buffer]) : packed(...chunks);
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
                items.set(item.symbol!, () =>
                {
                    const initial = initialValue(item.type, value!);
                    builder.module.globals.push({
                        kind: 'global', name: item.symbol!, isConst: !item.mutable, linkage: 'internal', align: layoutOf(item.type).align, type: initial.type, value: initial,
                    });
                });
            addStart(builder, items);
            // the functions of a program are written in the order of their symbols
            for (const name of [...items.keys()].sort((a, b) => a < b ? -1 : 1))
                items.get(name)!();
            return context.pass(builder.module);
        },
    },
];
