/**
 * Phase `llvm-lower`: the control flow graph of each function (`rustc`'s MIR), and the few passes of a debug build that
 * change what is generated. The order of the operations and of a branch's targets is `rustc`'s: the bytes depend on it.
 */
import type { SourcePosition } from '../../parser/types.js';
import { type Binary, type Block, type Expression, type FunctionItem, type LetStatement, type Local as Variable, type Pattern, startOf, type StaticItem, type Unary } from './ast.js';
import type { CheckState, ConstantValue } from './check.js';
import type { LibraryFunction } from './known.js';
import type { MirBinary } from './operators.js';
import { fieldTypes, isZeroSized } from './layout.js';
import { checkMoves } from './moves.js';
import { on, RustPhaseRoot, type Visit } from './phase.js';
import { boolType, finalType, isCopy, namedTypes, type RustType, unitType, wrap } from './types.js';

export type Local = number;
/** a local or a static, or a field of it (`path`: from the outside in) */
export type Place = ({ kind: 'local'; local: Local } | { kind: 'static'; item: StaticItem }) & { path?: number[] };
export type Operand =
    | { kind: 'constant'; type: RustType; value: ConstantValue }
    /**
     * `field`: of the (result, overflowed) pair of a checked operation; `move`: nothing reads the place after this (or it
     * is a value that cannot be copied)
     */
    | Place & { field?: 0 | 1; move?: boolean };
export type Rvalue =
    | { kind: 'use'; operand: Operand }
    | { kind: 'binary' | 'checked'; operation: MirBinary; left: Operand; right: Operand }
    /** `address`: is the address of the static null? */
    | { kind: 'not' | 'negate' | 'address'; operand: Operand }
    | { kind: 'cast'; operand: Operand; to: RustType }
    /** the fields of a struct or tuple, in the order they are declared */
    | { kind: 'aggregate'; type: RustType; operands: Operand[] };
/** (`static`: to a static, and `target` is no local; `path`: to a field; `declares`: `let` starts the life of `target`, there is no value) */
export interface Assignment { target: Local; value: Rvalue; static?: StaticItem; path?: number[]; declares?: boolean }
export type Callee = { kind: 'function'; item: FunctionItem } | LibraryFunction;
export type Terminator =
    | { kind: 'goto'; target: number }
    /** `zero` when the condition is false */
    | { kind: 'switch'; condition: Operand; zero: number; otherwise: number }
    | { kind: 'assert'; condition: Operand; expected: boolean; panic: string; at: SourcePosition; target: number }
    | { kind: 'call'; callee: Callee; args: Operand[]; result: Local; target?: number }
    | { kind: 'return' }
    | { kind: 'unreachable' };
export interface BasicBlock { statements: Assignment[]; end?: Terminator }
export interface MirFunction
{
    item: FunctionItem;
    /** the result, the parameters, then variables and temporaries */
    locals: { type: RustType; pair?: boolean; variable?: boolean; /** a variable that is not `mut` */ once?: boolean }[];
    blocks: BasicBlock[];
}

/** the operands of an operation, in order */
export const operandsOf = (value: Rvalue): Operand[] => 'left' in value ? [value.left, value.right] : value.kind === 'aggregate' ? value.operands : [value.operand];

export const placeType = (type: RustType, path: number[] = []): RustType => path.reduce((of, field) => fieldTypes(of)[field]!, type);
export const typeOf = (operand: Operand, locals: MirFunction['locals']): RustType =>
    operand.kind === 'constant' ? operand.type : placeType(operand.kind === 'static' ? operand.item.type : locals[operand.local]!.type, operand.path);

interface LoopTarget { label?: string; continues: number; breaks: number; result: Local }

/** how an expression is lowered: each kind gives what is natural to it, `Lowering` derives the rest */
interface Lowering
{
    /** writes the value to a local */
    into(target: Local): void;
    /** the operation whose result is the value */
    rvalue?(): Rvalue;
    /** where the value already is */
    place?(): Place;
    /** a constant, or nothing to compute */
    constant?: Operand;
    /** goes to `otherwise` when the value is false, and on when it is true */
    branch?(otherwise: number): void;
}

export class MirState
{
    readonly functions: MirFunction[] = [];
    current!: MirFunction;
    block = 0;
    loops: LoopTarget[] = [];
    variables = new Map<Variable, Local>();

    constructor(readonly check: CheckState) { }

    local(type: RustType, options: Omit<MirFunction['locals'][number], 'type'> = {}): Local
    {
        return this.current.locals.push({ type, ...options }) - 1;
    }

    newBlock(): number
    {
        return this.current.blocks.push({ statements: [] }) - 1;
    }

    assign(to: Local | Place, value: Rvalue): void
    {
        const target: Place = typeof to === 'number' ? { kind: 'local', local: to } : to;
        for (const part of [target, ...operandsOf(value)])
            if (part.kind === 'static' && part.item.mutable && value.kind !== 'address')
                this.checkAddress(part.item);
        const path = target.path ? { path: target.path } : {};
        this.current.blocks[this.block]!.statements.push(target.kind === 'local' ? { target: target.local, value, ...path } : { target: -1, value, static: target.item, ...path });
    }

    /** where the statement being written is in the source, for the checks it needs */
    position!: SourcePosition;

    /** a mutable static is used through a pointer: a debug build checks that it is not null (`CheckNull`) */
    private checkAddress(item: StaticItem): void
    {
        // (nothing is read from a static without a size: the check is there, but cannot fail)
        const isNull = this.temporary(boolType, { kind: 'address', operand: { kind: 'static', item } });
        const fails = this.temporary(boolType, { kind: 'binary', operation: 'BitAnd', left: isNull, right: { kind: 'constant', type: boolType, value: !isZeroSized(item.type) } });
        this.assert(this.temporary(boolType, { kind: 'not', operand: fails }), true, 'null_pointer_dereference', this.position);
    }

    /** ends the current block; what follows goes to `next`, or to a block nothing reaches */
    end(terminator: Terminator, next = this.newBlock()): void
    {
        this.current.blocks[this.block]!.end ??= terminator;
        this.block = next;
    }

    goto(target: number, next = target): void
    {
        this.end({ kind: 'goto', target }, next);
    }

    assert(condition: Operand, expected: boolean, panic: string, at: SourcePosition): void
    {
        const target = this.newBlock();
        this.end({ kind: 'assert', condition, expected, panic, at, target }, target);
    }

    /** a new temporary that holds `value` */
    temporary(type: RustType, value: Rvalue, options = {}): Operand & { kind: 'local' }
    {
        const local = this.local(type, options);
        this.assign(local, value);
        return { kind: 'local', local };
    }
}

const int = (type: RustType, value: bigint): Operand => ({ kind: 'constant', type, value });
const use = (operand: Operand): Rvalue => ({ kind: 'use', operand });

function operand(state: MirState, node: unknown, visit: (node: unknown) => Lowering): Operand
{
    const lowering = visit(node);
    if (lowering.constant)
        return lowering.constant;
    return temporary(state, node, lowering);
}

/** a new temporary with the value of an expression */
function temporary(state: MirState, node: unknown, lowering: Lowering): Operand & { kind: 'local' }
{
    const local = state.local(state.check.typeOf(node));
    lowering.into(local);
    return { kind: 'local', local, move: true };
}

/** where the value of an expression is: a new temporary when it is no place */
function placeOf(state: MirState, node: unknown, visit: (node: unknown) => Lowering): Place
{
    const lowering = visit(node);
    if (lowering.place)
        return lowering.place();
    const { local } = temporary(state, node, lowering);
    return { kind: 'local', local };
}

const consume = (place: Place, type: RustType): Rvalue => use({ ...place, ...(isCopy(type) ? {} : { move: true }) });

/** gives the variables of a pattern their local, in the order they are written */
function declarePattern(pattern: Pattern, state: MirState): void
{
    if (pattern.pattern === 'name')
    {
        const { local: variable } = pattern;
        const type = finalType(variable!.type);
        const local = state.local(type, { variable: true, ...(pattern.mutable ? {} : { once: true }) });
        state.variables.set(variable!, local);
        state.current.blocks[state.block]!.statements.push({ target: local, value: use({ kind: 'constant', type, value: 0n }), declares: true });
    }
    else if (pattern.pattern !== 'any')
        for (const element of pattern.elements)
            declarePattern(element, state);
}

/** gives the variables of a pattern the parts of the value at `place` */
function bindPattern(pattern: Pattern, place: Place, type: RustType, state: MirState): void
{
    if (pattern.pattern === 'name')
        state.assign(state.variables.get(pattern.local!)!, consume(place, type));
    else if (pattern.pattern !== 'any')
        pattern.elements.forEach((element, index) =>
        {
            const field = pattern.fields![index]!;
            bindPattern(element, { ...place, path: [...place.path ?? [], field] }, fieldTypes(type)[field]!, state);
        });
}

/** a place as an expression: its value is copied or moved out of it */
const placed = (state: MirState, node: unknown, place: () => Place): Lowering => ({
    place,
    into(target)
    {
        const from = place();
        state.position = startOf(node);
        state.assign(target, consume(from, state.check.typeOf(node)));
    },
});

function rvalue(state: MirState, node: unknown, visit: (node: unknown) => Lowering): Rvalue
{
    const lowering = visit(node);
    return lowering.rvalue ? lowering.rvalue() : use(operand(state, node, () => lowering));
}

function branch(state: MirState, node: unknown, visit: (node: unknown) => Lowering, otherwise: number): void
{
    const lowering = visit(node);
    if (lowering.branch)
        return lowering.branch(otherwise);
    const local = state.local(boolType);
    lowering.into(local);
    const then = state.newBlock();
    const zero = state.newBlock();
    state.end({ kind: 'switch', condition: { kind: 'local', local }, zero, otherwise: then }, zero);
    state.goto(otherwise, then);
}

/** an operation and the checks a debug build makes before it */
function operation(state: MirState, mir: MirBinary, type: RustType, left: Operand, right: Operand, rightType: RustType, at: SourcePosition): Rvalue
{
    const plain: Rvalue = { kind: 'binary', operation: mir, left, right };
    if (type.kind !== 'int')
        return plain;
    switch (mir)
    {
        case 'Add':
        case 'Sub':
        case 'Mul':
        {
            const pair = state.temporary(type, { kind: 'checked', operation: mir, left, right }, { pair: true });
            state.assert({ ...pair, field: 1 }, false, `${mir.toLowerCase()}_overflow`, at);
            return use({ ...pair, field: 0 });
        }
        case 'Shl':
        case 'Shr':
        {
            if (rightType.kind !== 'int')
                return plain;
            const unsigned = rightType.signed ? namedTypes.get(rightType.name.replace(/^i/, 'u'))! : rightType;
            const amount = rightType.signed ? state.temporary(unsigned, { kind: 'cast', operand: right, to: unsigned }) : right;
            const fits = state.temporary(boolType, { kind: 'binary', operation: 'Lt', left: amount, right: int(unsigned, BigInt(type.bits)) });
            state.assert(fits, true, `${mir.toLowerCase()}_overflow`, at);
            return plain;
        }
        case 'Div':
        case 'Rem':
        {
            const zero = state.temporary(boolType, { kind: 'binary', operation: 'Eq', left: right, right: int(type, 0n) });
            state.assert(zero, false, `${mir.toLowerCase()}_by_zero`, at);
            if (type.signed)
            {
                const minusOne = state.temporary(boolType, { kind: 'binary', operation: 'Eq', left: right, right: int(type, -1n) });
                const smallest = state.temporary(boolType, { kind: 'binary', operation: 'Eq', left, right: int(type, -(1n << BigInt(type.bits - 1))) });
                const overflows = state.temporary(boolType, { kind: 'binary', operation: 'BitAnd', left: minusOne, right: smallest });
                state.assert(overflows, false, `${mir.toLowerCase()}_overflow`, at);
            }
            return plain;
        }
        default:
            return plain;
    }
}

const lower = (kind: string, handle: Visit<MirState, Lowering>) => on<MirState, Lowering>('llvm-lower', kind, handle);
const nothing: Lowering = { into: () => undefined };
/** an expression that leaves: it writes no value */
const leaves = (leave: () => void): Lowering => ({ into: leave });

const computed = (state: MirState, compute: () => Rvalue): Lowering => ({ rvalue: compute, into: target => state.assign(target, compute()) });

function call(state: MirState, callee: Callee, values: Expression[], visit: (node: unknown) => Lowering, result: Local): void
{
    const args = values.map(value => operand(state, value, visit));
    const returnType = callee.kind === 'function' ? callee.item.returnType : callee.returnType;
    if (returnType.kind === 'never')
        return state.end({ kind: 'call', callee, args, result });
    const target = state.newBlock();
    state.end({ kind: 'call', callee, args, result, target }, target);
}

function lowerBlock(block: Block, state: MirState, visit: (node: unknown) => Lowering, target: Local): void
{
    for (const statement of block.statements)
        visit(statement).into(0);
    if (block.tail)
        visit(block.tail).into(target);
}

export const mirPlugins = [
    {
        'can_llvm-lower': (node: any): boolean => node.statementKind === 'program',
        'llvm-lower': (node: any, context: any, root: any) =>
        {
            const state = context.state as MirState;
            for (const item of state.check.crate.functions)
                if (item.body)
                    root['llvm-lower'](item, context).output.into(0);
            return context.pass({ statementKind: 'rust-mir', functions: state.functions, statics: state.check.crate.statics, main: state.check.main });
        },
    },

    lower('rust-fn', (node: FunctionItem, state, visit, context) => leaves(() =>
    {
        state.current = { item: node, locals: [], blocks: [] };
        state.variables = new Map();
        state.loops = [];
        state.local(node.returnType);
        for (const { pattern, type } of node.parameters)
        {
            const local = state.local(type, { variable: true, ...(pattern.pattern === 'name' && !pattern.mutable ? { once: true } : {}) });
            if (pattern.pattern === 'name')
                state.variables.set(pattern.local!, local);
        }
        state.block = state.newBlock();
        node.parameters.forEach(({ pattern, type }, index) =>
        {
            if (pattern.pattern === 'name')
                return;
            declarePattern(pattern, state);
            bindPattern(pattern, { kind: 'local', local: index + 1 }, type, state);
        });
        const exit = state.newBlock();
        state.loops.push({ label: 'return', continues: exit, breaks: exit, result: 0 });
        lowerBlock(node.body!, state, visit, 0);
        state.goto(exit);
        state.end({ kind: 'return' });
        for (const block of state.current.blocks)
            block.end ??= { kind: 'unreachable' };
        const problem = checkMoves(state.current);
        if (problem)
            context.reportRecoverableError(`${problem} (in '${node.name}')`, node.loc);
        else
            state.functions.push(simplify(state.current));
    })),

    lower('rust-let', (node: LetStatement, state, visit) => leaves(() =>
    {
        const { pattern } = node;
        if (pattern.pattern === 'name')
        {
            declarePattern(pattern, state);
            if (!node.init)
                return;
            const local = state.variables.get(pattern.local!)!;
            visit(node.init).into(local);
            // (what has no value to compute writes nothing)
            const type = finalType(pattern.local!.type);
            if (type.kind === 'unit')
                state.assign(local, use({ kind: 'constant', type, value: [] }));
            return;
        }
        const init = node.init as Expression;
        declarePattern(pattern, state);
        // (`let _ = a`: a variable or static is not even read)
        bindPattern(pattern, placeOf(state, init, visit), state.check.typeOf(init), state);
    })),

    lower('rust-expression', (node, state, visit) => leaves(() =>
    {
        const expression = node.expression;
        const type = state.check.typeOf(expression);
        // a value nothing reads is still computed
        visit(expression).into(state.local(type));
    })),

    lower('rust-literal', (node, state) =>
    {
        const type = state.check.typeOf(node);
        const value = type.kind === 'float' ? Number(node.value) : node.value;
        const constant: Operand = { kind: 'constant', type, value: type.kind === 'float' && type.bits === 32 ? Math.fround(value) : value };
        return { constant, into: target => state.assign(target, use(constant)) };
    }),

    lower('rust-unit', () => nothing),

    lower('rust-path', (node, state) =>
    {
        const binding = state.check.bindings.get(node)!;
        if (binding.kind === 'constant' || binding.kind === 'type-constant')
        {
            const constant: Operand = { kind: 'constant', type: binding.type, value: binding.value! };
            return { constant, into: target => state.assign(target, use(constant)) };
        }
        if (binding.kind === 'static')
            return placed(state, node, () => ({ kind: 'static', item: binding.item }));
        if (binding.kind === 'constructor')
            return { into: target => state.assign(target, { kind: 'aggregate', type: binding.type, operands: [] }) };
        return placed(state, node, () => ({ kind: 'local', local: state.variables.get(binding as Variable)! }));
    }),

    lower('rust-tuple', (node, state, visit) => computed(state, () =>
        ({ kind: 'aggregate', type: state.check.typeOf(node), operands: node.elements.map((element: Expression) => operand(state, element, visit)) }))),

    lower('rust-struct-value', (node, state, visit) => ({
        into(target)
        {
            const type = state.check.typeOf(node);
            const values: Operand[] = node.values.map((value: Expression) => operand(state, value, visit));
            const base = node.base && placeOf(state, node.base, visit);
            state.position = startOf(node);
            state.assign(target, {
                kind: 'aggregate', type, operands: fieldTypes(type).map((field, index) =>
                {
                    const given = node.fields.indexOf(index);
                    return given >= 0 ? values[given]! : (consume({ ...base, path: [...base.path ?? [], index] }, field) as { operand: Operand }).operand;
                }),
            });
        },
    })),

    lower('rust-field', (node, state, visit) => placed(state, node, () =>
    {
        const of = placeOf(state, node.of, visit);
        return { ...of, path: [...of.path ?? [], node.index] };
    })),

    lower('rust-method', (node, state, visit) => ({
        into: result => call(state, state.check.bindings.get(node) as Callee, [node.receiver, ...node.args], visit, result),
    })),

    lower('rust-call', (node, state, visit) => ({
        into(result)
        {
            const callee = state.check.bindings.get(node.callee)!;
            if (callee.kind === 'constructor')
                return state.assign(result, { kind: 'aggregate', type: callee.type, operands: node.args.map((arg: Expression) => operand(state, arg, visit)) });
            call(state, callee as Callee, node.args, visit, result);
        },
    })),

    lower('rust-block', (node: Block, state, visit) => ({ into: target => lowerBlock(node, state, visit, target) })),

    lower('rust-if', (node, state, visit) => ({
        into(target)
        {
            const otherwise = state.newBlock();
            const join = state.newBlock();
            branch(state, node.condition, visit, otherwise);
            visit(node.then).into(target);
            state.goto(join, otherwise);
            if (node.else)
                visit(node.else).into(target);
            state.goto(join);
        },
    })),

    lower('rust-while', (node, state, visit) => leaves(() =>
    {
        const again = state.newBlock();
        const exit = state.newBlock();
        const unit = state.local(unitType);
        state.goto(again);
        state.loops.push({ ...(node.label ? { label: node.label } : {}), continues: again, breaks: exit, result: unit });
        branch(state, node.condition, visit, exit);
        visit(node.body).into(unit);
        state.loops.pop();
        state.goto(again, exit);
    })),

    lower('rust-loop', (node, state, visit) => ({
        into(target)
        {
            const again = state.newBlock();
            const exit = state.newBlock();
            state.goto(again);
            state.loops.push({ ...(node.label ? { label: node.label } : {}), continues: again, breaks: exit, result: target });
            visit(node.body).into(state.local(unitType));
            state.loops.pop();
            state.goto(again, exit);
        },
    })),

    lower('rust-break', (node, state, visit) => leaves(() =>
    {
        const loop = findLoop(node, state);
        if (node.value)
            visit(node.value).into(loop.result);
        state.goto(loop.breaks, state.newBlock());
    })),
    lower('rust-continue', (node, state) => leaves(() => state.goto(findLoop(node, state).continues, state.newBlock()))),
    lower('rust-return', (node, state, visit) => leaves(() =>
    {
        if (node.value)
            visit(node.value).into(0);
        state.goto(state.loops[0]!.breaks, state.newBlock());
    })),

    lower('unary', (node: Unary, state, visit) =>
    {
        const type = state.check.typeOf(node);
        const { rule } = node.overloads[0]!.rust;
        const literal = node.operand as unknown as Expression;
        if (rule === 'negation' && literal.type === 'rust-literal')
        {
            const value = visit(literal).constant as Operand & { kind: 'constant' };
            const constant: Operand = { ...value, value: typeof value.value === 'bigint' && type.kind === 'int' ? wrap(-value.value, type.bits, true) : -(value.value as number) };
            return { constant, into: target => state.assign(target, use(constant)) };
        }
        const lowering = computed(state, () =>
        {
            const value = operand(state, node.operand, visit);
            if (rule === 'not')
                return { kind: 'not', operand: value };
            if (type.kind === 'int')
            {
                const smallest = state.temporary(boolType, { kind: 'binary', operation: 'Eq', left: value, right: int(type, -(1n << BigInt(type.bits - 1))) });
                state.assert(smallest, false, 'neg_overflow', startOf(node));
            }
            return { kind: 'negate', operand: value };
        });
        if (rule === 'not' && type.kind === 'bool')
            lowering.branch = otherwise =>
            {
                const isFalse = state.newBlock();
                branch(state, node.operand, visit, isFalse);
                state.goto(otherwise, isFalse);
            };
        return lowering;
    }),

    lower('binary', (node: Binary, state, visit) =>
    {
        const { rule, mir, assigns } = node.overloads[0]!.rust;
        if (rule === 'assignment' || assigns)
            return leaves(() =>
            {
                if (rule === 'assignment')
                {
                    const value = rvalue(state, node.right, visit);
                    const target = placeOf(state, node.left, visit);
                    state.position = startOf(node);
                    return state.assign(target, value);
                }
                const right = operand(state, node.right, visit);
                const target = placeOf(state, node.left, visit);
                state.position = startOf(node);
                state.assign(target, operation(state, mir as MirBinary, state.check.typeOf(node.left), target, right, state.check.typeOf(node.right), startOf(node)));
            });
        if (rule === 'cast')
            return computed(state, () =>
            {
                const from = state.check.typeOf(node.left);
                const to = node.right as unknown as RustType;
                const value = operand(state, node.left, visit);
                return from.name === to.name ? use(value) : { kind: 'cast', operand: value, to };
            });
        if (rule === 'logical')
            return {
                into(target)
                {
                    const shortCircuit = state.newBlock();
                    const join = state.newBlock();
                    if (mir === 'And')
                        branch(state, node.left, visit, shortCircuit);
                    else
                    {
                        const evaluate = state.newBlock();
                        branch(state, node.left, visit, evaluate);
                        state.goto(shortCircuit, evaluate);
                    }
                    visit(node.right).into(target);
                    state.goto(join, shortCircuit);
                    state.assign(target, use({ kind: 'constant', type: boolType, value: mir === 'Or' }));
                    state.goto(join);
                },
                branch(otherwise)
                {
                    if (mir === 'And')
                    {
                        branch(state, node.left, visit, otherwise);
                        return branch(state, node.right, visit, otherwise);
                    }
                    const second = state.newBlock();
                    const success = state.newBlock();
                    branch(state, node.left, visit, second);
                    state.goto(success, second);
                    branch(state, node.right, visit, otherwise);
                    state.goto(success);
                },
            };
        return computed(state, () =>
        {
            const left = operand(state, node.left, visit);
            const right = operand(state, node.right, visit);
            return operation(state, mir as MirBinary, state.check.typeOf(node.left), left, right, state.check.typeOf(node.right), startOf(node));
        });
    }),
];

function findLoop(node: { label?: string }, state: MirState): LoopTarget
{
    return (node.label ? state.loops.findLast(loop => loop.label === node.label) : state.loops.at(-1))!;
}

export function successors(block: BasicBlock): number[]
{
    const end = block.end!;
    switch (end.kind)
    {
        case 'goto':
        case 'assert':
            return [end.target];
        case 'switch':
            return [end.zero, end.otherwise];
        case 'call':
            return end.target === undefined ? [] : [end.target];
        default:
            return [];
    }
}

/** the blocks the first one reaches, in reverse postorder; `rustc` visits the last successor of a block first */
export function reachable(blocks: BasicBlock[], successorsOf = successors): number[]
{
    const order: number[] = [];
    const seen = new Set([0]);
    const stack: { block: number; next: number[] }[] = [{ block: 0, next: successorsOf(blocks[0]!) }];
    while (stack.length)
    {
        const top = stack.at(-1)!;
        const next = top.next.pop();
        if (next === undefined)
            order.push(stack.pop()!.block);
        else if (!seen.has(next))
        {
            seen.add(next);
            stack.push({ block: next, next: successorsOf(blocks[next]!) });
        }
    }
    return order.reverse();
}

/** `InstSimplify`: a comparison with `true` or `false` is the other value, or its opposite */
function simplifyComparison(value: Rvalue): Rvalue
{
    if (value.kind !== 'binary' || value.operation !== 'Eq' && value.operation !== 'Ne')
        return value;
    const { left, right, operation: mir } = value;
    const is = (operand: Operand, constant: boolean): boolean => operand.kind === 'constant' && operand.value === constant;
    for (const [kind, constant] of [['use', mir === 'Eq'], ['not', mir === 'Ne']] as const)
        for (const [operand, other] of [[left, right], [right, left]] as const)
            if (is(operand, constant))
                return { kind, operand: other };
    return value;
}

/** the passes of a debug build that matter here, in `rustc`'s order: none simplifies the graph again after the last one, and it shows */
function simplify(mir: MirFunction): MirFunction
{
    const { blocks, locals } = mir;
    simplifyGraph(blocks);
    // `RemoveZsts`
    for (const block of blocks)
    {
        block.statements = block.statements.filter(({ target, static: item, path, declares }) =>
            !declares && !isZeroSized(placeType(item ? item.type : locals[target]!.type, path)));
        // (a static without a size still has an address)
        const addresses = new Set(block.statements.flatMap(({ value }) => value.kind === 'address' ? [value.operand] : []));
        eachOperand(block, (operand, replace) =>
        {
            const type = typeOf(operand, locals);
            if (operand.kind !== 'constant' && isZeroSized(type) && !addresses.has(operand))
                replace({ kind: 'constant', type, value: [] });
        });
    }
    // (blocks no branch leads to any more stay until the graph is simplified again, and what they read counts as read)
    const present = simplifyGraph(blocks);
    for (const block of present)
        for (const statement of block.statements)
            statement.value = simplifyComparison(statement.value);
    foldBranches(present);
    removeUnused(mir, present);
    inlineSingleUseConstants(mir, present);
    foldBranches(present);
    const left = simplifyGraph(blocks);
    propagateCopies(mir);
    removeUnused(mir, left);
    return mir;
}

/** the constant a block branches on: the condition itself, or what its last statement gives it */
function knownCondition({ statements, end }: BasicBlock): ConstantValue | undefined
{
    if (end!.kind !== 'switch' && end!.kind !== 'assert')
        return undefined;
    const { condition } = end!;
    if (condition.kind === 'constant')
        return condition.value;
    const last = statements.at(-1);
    return end!.kind === 'switch' && condition.kind === 'local' && !condition.path && !last?.path && last?.target === condition.local && last.value.kind === 'use' && last.value.operand.kind === 'constant' ? last.value.operand.value : undefined;
}

/** `SimplifyConstCondition` */
function foldBranches(blocks: BasicBlock[]): void
{
    for (const block of blocks)
    {
        const end = block.end!;
        const known = knownCondition(block);
        if (end.kind === 'switch' && known !== undefined)
            block.end = { kind: 'goto', target: known ? end.otherwise : end.zero };
        else if (end.kind === 'assert' && known === end.expected)
            block.end = { kind: 'goto', target: end.target };
    }
}

/** `SimplifyCfg`: skips empty blocks, joins a block to the only one that leads to it, and drops a branch whose ways are the same. Returns the blocks left. */
function simplifyGraph(blocks: BasicBlock[]): BasicBlock[]
{
    for (let changed = true; changed;)
    {
        changed = false;
        const order = reachable(blocks);
        const predecessors = new Map<number, number>([[0, 1]]);
        for (const index of order)
            for (const next of successors(blocks[index]!))
                predecessors.set(next, (predecessors.get(next) ?? 0) + 1);
        const retarget = (from: number): number =>
        {
            const seen = new Set<number>();
            let target = from;
            for (let end = blocks[target]!.end!; !blocks[target]!.statements.length && end.kind === 'goto' && !seen.has(target); end = blocks[target]!.end!)
            {
                seen.add(target);
                target = end.target;
            }
            changed ||= target !== from;
            return target;
        };
        for (const index of order)
        {
            const block = blocks[index]!;
            const end = block.end!;
            if (end.kind === 'switch')
            {
                end.zero = retarget(end.zero);
                end.otherwise = retarget(end.otherwise);
                if (end.zero === end.otherwise)
                {
                    block.end = { kind: 'goto', target: end.zero };
                    changed = true;
                }
            }
            else if ('target' in end && end.target !== undefined)
                end.target = retarget(end.target);
            const after = block.end!;
            if (!changed && after.kind === 'goto' && predecessors.get(after.target) === 1 && after.target !== index)
            {
                block.statements.push(...blocks[after.target]!.statements);
                block.end = blocks[after.target]!.end!;
                changed = true;
                break;
            }
        }
    }
    return reachable(blocks).map(index => blocks[index]!);
}

/** calls `visit` with each operand a block reads, and what replaces it */
function eachOperand(block: BasicBlock, visit: (operand: Operand, replace: (by: Operand) => void) => void): void
{
    for (const { value } of block.statements)
        if (value.kind === 'aggregate')
            value.operands.forEach((operand, index) => visit(operand, by => value.operands[index] = by));
        else if ('left' in value)
        {
            visit(value.left, by => value.left = by);
            visit(value.right, by => value.right = by);
        }
        else
            visit(value.operand, by => value.operand = by);
    const end = block.end!;
    if (end.kind === 'switch' || end.kind === 'assert')
        visit(end.condition, by => end.condition = by);
    else if (end.kind === 'call')
        end.args.forEach((arg, index) => visit(arg, by => end.args[index] = by));
}

/** for each block, the blocks that always run before it, and itself */
export function dominators(blocks: BasicBlock[], order: number[]): Map<number, Set<number>>
{
    const result = new Map(order.map(index => [index, new Set(index === 0 ? [0] : order)]));
    const incoming = new Map<number, number[]>(order.map(index => [index, []]));
    for (const index of order)
        for (const next of successors(blocks[index]!))
            incoming.get(next)!.push(index);
    for (let changed = true; changed;)
    {
        changed = false;
        for (const index of order)
        {
            const before = result.get(index)!;
            const common = new Set([...before].filter(candidate => candidate === index || index !== 0 && incoming.get(index)!.every(from => result.get(from)!.has(candidate))));
            changed ||= common.size !== before.size;
            result.set(index, common);
        }
    }
    return result;
}

/**
 * The block from whose start the result of a call is set: the one the call goes on to, when nothing else leads there
 * without the call. Otherwise there is none (-1).
 */
export function setByCall(end: Terminator & { kind: 'call' }, block: number, dominatorsOf: Map<number, Set<number>>): number
{
    return end.target !== undefined && end.target !== block && dominatorsOf.get(end.target)!.has(block) ? end.target : -1;
}

/** the locals set once, before everything that reads them */
function singleAssignment({ blocks, item }: MirFunction, order: number[]): Set<Local>
{
    const definitions = new Map<Local, { block: number; statement: number }>(item.parameters.map((_, index) => [index + 1, { block: 0, statement: -1 }]));
    const others = new Set<Local>();
    const dominatorsOf = dominators(blocks, order);
    const define = (local: Local, block: number, statement: number): void =>
    {
        if (definitions.has(local))
            others.add(local);
        definitions.set(local, { block, statement });
    };
    for (const index of order)
    {
        const { statements, end } = blocks[index]!;
        statements.forEach(({ target, static: item, path }, position) => item || (path ? others.add(target) : define(target, index, position)));
        if (end!.kind === 'call')
            define(end!.result, setByCall(end!, index, dominatorsOf), -1);
    }
    for (const index of order)
    {
        const read = (operand: Operand, position: number): void =>
        {
            const definition = operand.kind === 'local' ? definitions.get(operand.local) : undefined;
            if (operand.kind === 'local' && !(definition && (definition.block === index ? definition.statement < position : dominatorsOf.get(index)!.has(definition.block))))
                others.add(operand.local);
        };
        const { statements, end } = blocks[index]!;
        statements.forEach(({ value }, position) => operandsOf(value).forEach(operand => read(operand, position)));
        eachOperand({ statements: [], end: end! }, operand => read(operand, statements.length));
        if (end!.kind === 'return')
            read({ kind: 'local', local: 0 }, statements.length);
    }
    return new Set([...definitions.keys()].filter(local => !others.has(local)));
}

/** `CopyProp`: a local that is only ever a copy of another is the other */
function propagateCopies(mir: MirFunction): void
{
    const { blocks, item } = mir;
    const order = reachable(blocks);
    const single = singleAssignment(mir, order);
    const heads = new Map<Local, Local>([...single].map(local => [local, local]));
    for (const index of order)
        for (const { target, value, path } of blocks[index]!.statements)
        {
            if (path || value.kind !== 'use' || value.operand.kind !== 'local' || value.operand.path || value.operand.field !== undefined || !single.has(target) || !single.has(value.operand.local))
                continue;
            const head = heads.get(value.operand.local)!;
            if (target !== 0)
                heads.set(target, head);
            else if (head > item.parameters.length)
                // the result cannot have another name: the local it copies takes its place
                for (const [local, current] of heads)
                    if (current === head)
                        heads.set(local, 0);
        }
    const joined = new Set([...heads].filter(([local, head]) => local !== head).flat());
    for (const index of order)
    {
        const block = blocks[index]!;
        eachOperand(block, (operand, replace) =>
        {
            // (what has another name now is still read by it)
            if (operand.kind === 'local' && operand.move && joined.has(operand.local))
                replace(operand = { ...operand, move: false });
            const head = operand.kind === 'local' ? heads.get(operand.local) : undefined;
            if (operand.kind === 'local' && head !== undefined && head !== operand.local)
                replace({ ...operand, local: head });
        });
        for (const statement of block.statements)
            statement.target = heads.get(statement.target) ?? statement.target;
        if (block.end!.kind === 'call')
            block.end!.result = heads.get(block.end!.result) ?? block.end!.result;
        block.statements = block.statements.filter(({ target, value, path }) => !(!path && value.kind === 'use' && value.operand.kind === 'local' && !value.operand.path && value.operand.field === undefined && value.operand.local === target));
    }
}

/** `SimplifyLocals`: a temporary nothing reads is not computed (a variable of the program is: the debugger may show it) */
function removeUnused({ locals }: MirFunction, blocks: BasicBlock[]): void
{
    for (let changed = true; changed;)
    {
        changed = false;
        const used = new Set<Local>();
        for (const block of blocks)
        {
            eachOperand(block, operand => void (operand.kind === 'local' && used.add(operand.local)));
            // (a local that takes the result of a call counts as read)
            if (block.end!.kind === 'call')
                used.add(block.end!.result);
        }
        for (const block of blocks)
        {
            const kept = block.statements.filter(({ target }) => target <= 0 || locals[target]!.variable || used.has(target));
            changed ||= kept.length !== block.statements.length;
            block.statements = kept;
        }
    }
}

/** `SingleUseConsts`: a local that is set to a constant, once, and read once is that constant */
function inlineSingleUseConstants({ item }: MirFunction, blocks: BasicBlock[]): void
{
    const assignments = new Map<Local, Assignment[]>();
    const uses = new Map<Local, ((by: Operand) => void)[]>();
    /** those with a field that is used on its own */
    const parts = new Set<Local>();
    for (const block of blocks)
    {
        for (const statement of block.statements.filter(statement => !statement.static))
            {
            assignments.set(statement.target, [...assignments.get(statement.target) ?? [], statement]);
            if (statement.path)
                parts.add(statement.target);
        }
        if (block.end!.kind === 'call')
            assignments.set(block.end!.result, [...assignments.get(block.end!.result) ?? [], { target: block.end!.result, value: use({ kind: 'local', local: 0 }) }]);
        eachOperand(block, operand => void (operand.kind === 'local' && operand.path && parts.add(operand.local)));
        eachOperand(block, (operand, replace) => void (operand.kind === 'local' && uses.set(operand.local, [...uses.get(operand.local) ?? [], replace])));
    }
    // (all chosen before anything changes: what becomes a constant here is not one for this pass)
    const chosen = [...assignments].filter(([local, [assignment, another]]) => local > item.parameters.length && !another && !parts.has(local)
        && assignment!.value.kind === 'use' && assignment!.value.operand.kind === 'constant' && (uses.get(local)?.length ?? 0) <= 1);
    const removed = new Set<Assignment>();
    for (const [local, [assignment]] of chosen)
    {
        uses.get(local)?.[0]?.((assignment!.value as { operand: Operand }).operand);
        removed.add(assignment!);
    }
    for (const block of blocks)
        block.statements = block.statements.filter(statement => !removed.has(statement));
}

/**
 * The blocks that can run, knowing the branches on a constant, in reverse postorder of what is left: the others are still
 * blocks of the function, but hold only `unreachable`.
 */
export const runnable = (blocks: BasicBlock[]): number[] => reachable(blocks, block =>
{
    const { end } = block;
    const known = end!.kind === 'switch' ? knownCondition(block) : undefined;
    return known !== undefined && end!.kind === 'switch' ? [known ? end!.otherwise : end!.zero] : successors(block);
});

/** (a new one for each compile: a root is bound to the loader that first initialized it) */
export const mirRoot = () => new RustPhaseRoot('llvm-lower', executed => new MirState(executed.inferType.state as CheckState));
