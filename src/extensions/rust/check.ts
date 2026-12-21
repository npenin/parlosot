/** Phase `inferType`: names, types and constants of a Rust program. */
import type { Binary, Block, ConstantItem, Expression, FunctionItem, LetStatement, Local, Unary } from './ast.js';
import { startOf } from './ast.js';
import type { SourceSpan } from '../../parser/types.js';
import { type LibraryFunction, libraryFunctions } from './known.js';
import { on, type RustContext, RustPhaseRoot, type Visit } from './phase.js';
import { bitsOf, boolType, charType, finalType, isZeroSized, neverType, resolve, type RustType, unify, unitType, variable, wrap } from './types.js';

export type ConstantValue = bigint | number | boolean;
export interface Constant { kind: 'constant'; item: ConstantItem; type: RustType; value?: ConstantValue }
export interface CrateFunction { kind: 'function'; item: FunctionItem }
export type Binding = Local | Constant | CrateFunction | LibraryFunction;

interface LoopScope { label?: string; type: RustType; breaks: boolean; value: boolean; inCondition?: boolean }

export class CheckState
{
    readonly types = new Map<unknown, RustType>();
    /** what each path stands for */
    readonly bindings = new Map<unknown, Binding>();
    readonly items = new Map<string, Constant | CrateFunction>();
    scopes: Map<string, Local>[] = [];
    loops: LoopScope[] = [];
    returnType: RustType = unitType;
    unsafe = 0;
    /** the paths that are called: a function can be nothing else here */
    readonly callees = new Set<unknown>();
    /** the literals with a `-` in front */
    readonly negated = new Set<unknown>();
    /** what can only be checked once every type is known */
    readonly later: (() => void)[] = [];

    typeOf(node: unknown): RustType
    {
        const type = this.types.get(node);
        if (!type)
            throw new Error(`no type for ${JSON.stringify((node as { type?: string }).type)}`);
        return finalType(type);
    }
}

type Context = RustContext<CheckState>;
const check = (kind: string, handle: Visit<CheckState, RustType>) =>
    on<CheckState, RustType>('inferType', kind, (node, state, visit, context) =>
    {
        // (after an error a child may give nothing)
        const type = handle(node, state, child => visit(child) ?? variable('any'), context) ?? unitType;
        state.types.set(node, type);
        return type;
    });

const show = (type: RustType): string => resolve(type).name;

/** `!` becomes any type; nothing else changes by itself */
function expect(actual: RustType, wanted: RustType, node: unknown, context: Context): void
{
    if (resolve(actual).kind === 'never')
        return;
    if (!unify(actual, wanted))
        context.reportRecoverableError(`mismatched types: expected '${show(wanted)}', found '${show(actual)}'`, startOf(node));
}

/** the type of two branches */
function join(left: RustType, right: RustType, node: unknown, context: Context): RustType
{
    if (resolve(left).kind === 'never')
        return right;
    expect(right, left, node, context);
    return left;
}

/** a type the operator takes: a literal's variable counts as what it can become */
function isOneOf(type: RustType, kinds: string[]): boolean
{
    const resolved = resolve(type);
    return kinds.includes(resolved.kind === 'variable' ? resolved.of : resolved.kind);
}

function operatorType(node: Binary, left: RustType, right: RustType, context: Context): RustType
{
    const { rule, assigns } = node.overloads[0]!.rust;
    const symbol = node.operator;
    const refuse = (): RustType =>
    {
        context.reportRecoverableError(`no implementation for '${show(left)} ${symbol} ${show(right)}'`, startOf(node));
        return left;
    };
    let result: RustType;
    switch (rule)
    {
        case 'arithmetic':
            if (!unify(left, right) || !isOneOf(left, ['int', 'float']))
                return refuse();
            result = left;
            break;
        case 'bitwise':
            if (!unify(left, right) || !isOneOf(left, ['int', 'bool']))
                return refuse();
            result = left;
            break;
        case 'shift':
            if (!isOneOf(left, ['int']) || !isOneOf(right, ['int']))
                return refuse();
            result = left;
            break;
        case 'comparison':
            if (!unify(left, right) || !isOneOf(left, ['int', 'float', 'bool', 'char']))
                return refuse();
            result = boolType;
            break;
        default:
            return refuse();
    }
    return assigns ? unitType : result;
}

function assignable(target: Expression, state: CheckState, context: Context): void
{
    const binding = state.bindings.get(target);
    if (binding?.kind !== 'local')
        context.reportRecoverableError('this cannot be assigned: only local variables can', startOf(target));
    else if (!binding.mutable)
        context.reportRecoverableError(`cannot assign twice to immutable variable '${binding.name}'`, startOf(target));
}

/** a name in a pattern that already stands for a constant or a variant is that value, not a new variable */
function bindable(name: string, state: CheckState, context: Context, at: SourceSpan): void
{
    if (state.items.get(name)?.kind === 'constant' || preludeValues.has(name))
        context.reportRecoverableError(`'${name}' is a constant or a variant here, not a new variable: such patterns are not supported`, at);
}

/** the values of the prelude a pattern can name */
const preludeValues = new Set(['None', 'Some', 'Ok', 'Err']);

function declare(state: CheckState, name: string, type: RustType, mutable: boolean, parameter: boolean): Local
{
    const local: Local = { kind: 'local', name, type, mutable, parameter };
    state.scopes.at(-1)!.set(name, local);
    return local;
}

function literalOf(node: Expression): 'plain' | 'negative' | undefined
{
    const inner = node as Expression | Unary;
    if (inner.type === 'rust-literal')
        return 'plain';
    return 'overloads' in inner && 'operand' in inner && literalOf(inner.operand as unknown as Expression) ? 'negative' : undefined;
}

/** what a `break` or `continue` leaves */
function findLoop(node: { label?: string }, state: CheckState, context: Context): LoopScope | undefined
{
    const loop = node.label ? state.loops.findLast(candidate => candidate.label === node.label) : state.loops.at(-1);
    if (!loop)
        context.reportRecoverableError(node.label ? `use of undeclared label '${node.label}'` : 'not inside a loop', startOf(node));
    else if (loop.inCondition && !node.label)
        context.reportRecoverableError('a label is needed to leave a loop from its own condition', startOf(node));
    return loop;
}

/** the value of a constant expression; integers are exact, then checked against their type */
function evaluate(node: Expression, state: CheckState, context: Context): ConstantValue
{
    const fail = (message: string): ConstantValue =>
    {
        context.reportRecoverableError(message, startOf(node));
        return 0n;
    };
    const type = state.typeOf(node);
    const fit = (value: ConstantValue): ConstantValue =>
        typeof value === 'bigint' && type.kind === 'int' && wrap(value, type.bits, type.signed) !== value ? fail('this constant overflows its type')
            : typeof value === 'number' && bitsOf(type) === 32 ? Math.fround(value) : value;
    const inner = node as Expression | Binary | Unary;
    if (inner.type === 'rust-literal')
        return fit(inner.value);
    if (inner.type === 'rust-path')
    {
        const binding = state.bindings.get(inner);
        return binding?.kind === 'constant' ? constantValue(binding, state, context) : fail('not a constant');
    }
    if ('overloads' in inner)
    {
        const { rule, mir } = inner.overloads[0]!.rust;
        if ('operand' in inner && rule === 'negation')
            return fit(-(evaluate(inner.operand as unknown as Expression, state, context) as number));
        if ('left' in inner && rule === 'arithmetic')
        {
            const left = evaluate(inner.left as unknown as Expression, state, context) as bigint;
            const right = evaluate(inner.right as unknown as Expression, state, context) as bigint;
            if ((mir === 'Div' || mir === 'Rem') && right === 0n)
                return fail('this constant divides by zero');
            return fit(mir === 'Add' ? left + right : mir === 'Sub' ? left - right : mir === 'Mul' ? left * right : mir === 'Div' ? left / right : left % right);
        }
    }
    return fail('this constant expression is not supported');
}

const evaluating = new Set<Constant>();

export function constantValue(constant: Constant, state: CheckState, context: Context): ConstantValue
{
    if (constant.value === undefined)
    {
        if (evaluating.has(constant))
        {
            context.reportRecoverableError(`cycle in the value of '${constant.item.name}'`, constant.item.loc);
            return 0n;
        }
        evaluating.add(constant);
        constant.value = evaluate(constant.item.value, state, context);
        evaluating.delete(constant);
    }
    return constant.value;
}

export const checkPlugins = [
    check('program', (node, state, visit, context) =>
    {
        for (const item of node.statements as (FunctionItem | ConstantItem)[])
        {
            if (state.items.has(item.name))
                context.reportRecoverableError(`'${item.name}' is defined several times`, item.loc);
            state.items.set(item.name, item.statementKind === 'rust-fn' ? { kind: 'function', item } : { kind: 'constant', item, type: item.type });
        }
        for (const item of node.statements)
            visit(item);
        const main = state.items.get('main');
        if (main?.kind !== 'function' || !main.item.body || main.item.parameters.length || main.item.returnType.kind !== 'unit')
            context.reportRecoverableError("the program needs a 'fn main()' without parameters and result", node.loc);
        for (const check of state.later)
            check();
        if (context.success)
            for (const item of state.items.values())
                if (item.kind === 'constant')
                    constantValue(item, state, context);
        return unitType;
    }),

    check('rust-const', (node: ConstantItem, _state, visit, context) =>
    {
        expect(visit(node.value), node.type, node.value, context);
        return unitType;
    }),

    check('rust-fn', (node: FunctionItem, state, visit, context) =>
    {
        if (!node.body)
        {
            for (const type of [node.returnType, ...node.parameters.map(parameter => parameter.type)])
                if (bitsOf(type) === 128 || type.kind === 'char' || type.kind === 'never')
                    context.reportRecoverableError(`'${type.name}' is not supported in a C function`, node.loc);
            return unitType;
        }
        state.scopes = [new Map()];
        state.loops = [];
        state.returnType = node.returnType;
        const names = new Set<string>();
        for (const parameter of node.parameters)
        {
            if (names.has(parameter.name))
                context.reportRecoverableError(`identifier '${parameter.name}' is bound more than once in this parameter list`, node.loc);
            names.add(parameter.name);
            bindable(parameter.name, state, context, node.loc);
        }
        for (const parameter of node.parameters)
            parameter.local = declare(state, parameter.name, parameter.type, parameter.mutable, true);
        expect(visit(node.body), node.returnType, node.body.tail ?? node.body, context);
        return unitType;
    }),

    check('rust-block', (node: Block, state, visit, context) =>
    {
        state.scopes.push(new Map());
        if (node.unsafe)
            state.unsafe++;
        let diverges = false;
        for (const statement of node.statements)
            if (resolve(visit(statement)).kind === 'never')
                diverges = true;
        const type = node.tail ? visit(node.tail) : diverges ? neverType : unitType;
        if (node.unsafe)
            state.unsafe--;
        state.scopes.pop();
        return type;
    }),

    check('rust-let', (node: LetStatement, state, visit, context) =>
    {
        bindable(node.name, state, context, node.loc);
        const type = node.type ?? variable('any');
        const init = node.init && visit(node.init);
        if (init)
            expect(init, type, node.init, context);
        else if (!node.mutable)
            context.reportRecoverableError(`'let ${node.name};' without a value needs 'mut' in this subset`, node.loc);
        node.local = declare(state, node.name, type, node.mutable, false);
        return init && resolve(init).kind === 'never' ? neverType : unitType;
    }),

    check('rust-expression', (node, _state, visit, context) =>
    {
        const type = visit(node.expression);
        if (!node.semicolon)
            expect(type, unitType, node.expression, context);
        return resolve(type).kind === 'never' ? neverType : unitType;
    }),

    check('rust-literal', (node, state, _visit, context) =>
    {
        if (node.literal === 'int')
            state.later.push(() =>
            {
                const type = state.typeOf(node);
                const value = state.negated.has(node) ? -node.value : node.value;
                if (type.kind === 'int' && wrap(value, type.bits, type.signed) !== value)
                    context.reportRecoverableError(`literal out of range for '${type.name}'`, node.loc);
            });
        return node.literal === 'bool' ? boolType : node.literal === 'char' ? charType : node.suffix ?? variable(node.literal);
    }),
    check('rust-unit', () => unitType),

    check('rust-path', (node, state, _visit, context) =>
    {
        const name = node.path.join('::');
        const binding = node.path.length === 1
            ? state.scopes.findLast(scope => scope.has(name))?.get(name) ?? state.items.get(name)
            : libraryFunctions.find(candidate => candidate.path.join('::') === name);
        if (!binding)
            context.reportRecoverableError(`cannot find '${name}' in this scope`, node.loc);
        else
            state.bindings.set(node, binding);
        if ((binding?.kind === 'function' || binding?.kind === 'library') && !state.callees.has(node))
            context.reportRecoverableError(`a function used as a value is not supported: '${name}'`, node.loc);
        return binding?.kind === 'local' || binding?.kind === 'constant' ? binding.type : variable('any');
    }),

    check('rust-call', (node, state, visit, context) =>
    {
        state.callees.add(node.callee);
        visit(node.callee);
        const binding = state.bindings.get(node.callee);
        const args: RustType[] = node.args.map(visit);
        if (binding?.kind !== 'function' && binding?.kind !== 'library')
        {
            if (binding)
                context.reportRecoverableError('this is not a function', startOf(node));
            return variable('any');
        }
        const [parameters, returnType] = binding.kind === 'function'
            ? [binding.item.parameters.map(parameter => parameter.type), binding.item.returnType] : [binding.parameters, binding.returnType];
        if (binding.kind === 'function' && !binding.item.body && !state.unsafe)
            context.reportRecoverableError(`call to C function '${binding.item.name}' needs an 'unsafe' block`, startOf(node));
        if (args.length !== parameters.length)
            context.reportRecoverableError(`this function takes ${parameters.length} arguments but ${args.length} were given`, startOf(node));
        else
            args.forEach((type, index) => expect(type, parameters[index]!, node.args[index], context));
        return returnType;
    }),

    check('rust-if', (node, _state, visit, context) =>
    {
        expect(visit(node.condition), boolType, node.condition, context);
        const then = visit(node.then);
        if (node.else)
            return join(then, visit(node.else), node.else, context);
        expect(then, unitType, node.then, context);
        return unitType;
    }),

    check('rust-while', (node, state, visit, context) =>
    {
        const loop: LoopScope = { ...(node.label ? { label: node.label } : {}), type: unitType, breaks: true, value: false, inCondition: true };
        state.loops.push(loop);
        expect(visit(node.condition), boolType, node.condition, context);
        loop.inCondition = false;
        expect(visit(node.body), unitType, node.body, context);
        state.loops.pop();
        return unitType;
    }),

    check('rust-loop', (node, state, visit, context) =>
    {
        const loop: LoopScope = { ...(node.label ? { label: node.label } : {}), type: variable('any'), breaks: false, value: true };
        state.loops.push(loop);
        expect(visit(node.body), unitType, node.body, context);
        state.loops.pop();
        return loop.breaks ? loop.type : neverType;
    }),

    check('rust-break', (node, state, visit, context) =>
    {
        const value = node.value && visit(node.value);
        const loop = findLoop(node, state, context);
        if (loop)
        {
            loop.breaks = true;
            if (value && !loop.value)
                context.reportRecoverableError("'break' with a value from a 'while' loop", startOf(node));
            else
                expect(value ?? unitType, loop.type, node, context);
        }
        return neverType;
    }),

    check('rust-continue', (node, state, _visit, context) =>
    {
        findLoop(node, state, context);
        return neverType;
    }),

    check('rust-return', (node, state, visit, context) =>
    {
        expect(node.value ? visit(node.value) : unitType, state.returnType, node.value ?? node, context);
        return neverType;
    }),

    check('unary', (node: Unary, state, visit, context) =>
    {
        const operand = visit(node.operand);
        if (node.overloads[0]!.rust.rule === 'negation')
        {
            if ((node.operand as unknown as Expression).type === 'rust-literal')
                state.negated.add(node.operand);
            state.later.push(() =>
            {
                const type = state.typeOf(node);
                if (type.kind === 'int' && !type.signed)
                    context.reportRecoverableError(`cannot apply unary operator '-' to type '${type.name}'`, startOf(node));
            });
        }
        const allowed = node.overloads[0]!.rust.rule === 'negation' ? ['int', 'float'] : ['int', 'bool'];
        if (!isOneOf(operand, allowed))
            context.reportRecoverableError(`cannot apply unary operator '${node.operator}' to type '${show(operand)}'`, startOf(node));
        return operand;
    }),

    check('binary', (node: Binary, state, visit, context) =>
    {
        const { rule, assigns } = node.overloads[0]!.rust;
        const left = visit(node.left);
        if (rule === 'cast')
        {
            const target = node.right as unknown as RustType;
            const from = resolve(left);
            const numeric = ['int', 'float'];
            const allowed = numeric.includes(target.kind) && isOneOf(left, numeric)
                || target.kind === 'int' && isOneOf(left, ['bool', 'char']) || target.kind === 'char' && (from.name === 'u8' || isOneOf(left, ['char']))
                || target.kind === from.kind && !isZeroSized(target);
            if (!allowed)
                context.reportRecoverableError(`casting '${show(left)}' as '${target.name}' is not supported`, startOf(node));
            // `5 as u8`: a literal takes the type it is cast to (a variable does not: it is an `i32` by then)
            const literal = literalOf(node.left as unknown as Expression);
            if (from.kind === 'variable' && literal)
            {
                if (from.of === target.kind)
                    unify(left, target);
                if (literal === 'negative' && target.kind === 'int' && !target.signed)
                    context.reportRecoverableError(`cannot apply unary operator '-' to type '${target.name}'`, startOf(node));
            }
            if (target.kind === 'char' && from.kind === 'variable')
                context.reportRecoverableError('only `u8` can be cast as `char`', startOf(node));
            return target;
        }
        const right = visit(node.right);
        if (rule === 'logical')
        {
            expect(left, boolType, node.left, context);
            expect(right, boolType, node.right, context);
            return boolType;
        }
        if (rule === 'assignment' || assigns)
            assignable(node.left as unknown as Expression, state, context);
        if (rule === 'assignment')
        {
            expect(right, left, node.right, context);
            return unitType;
        }
        const first = node.left as unknown as Binary & { parenthesis?: unknown };
        if (rule === 'comparison' && first.overloads?.[0]?.rust.rule === 'comparison' && !first.parenthesis)
            context.reportRecoverableError('comparison operators cannot be chained', startOf(node));
        return operatorType(node, left, right, context);
    }),
];

/** (a new one for each compile: a root is bound to the loader that first initialized it) */
export const checkRoot = () => new RustPhaseRoot('inferType', () => new CheckState(), false);
