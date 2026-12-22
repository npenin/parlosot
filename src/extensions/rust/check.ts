/** Phase `inferType`: names, types and constants of a Rust program. */
import type { Binary, Block, ConstantItem, Expression, FunctionItem, LetStatement, Local, Pattern, StaticItem, Unary } from './ast.js';
import { startOf } from './ast.js';
import type { PathElement } from './symbols.js';
import type { CrateOptions } from './syntax.js';
import type { SourceSpan } from '../../parser/types.js';
import { type Constant, type Constructor, Crate, Module, type Static, type Value } from './modules.js';
import { fieldTypes } from './layout.js';
import { on, type RustContext, RustPhaseRoot, type Visit } from './phase.js';
import { bitsOf, boolType, charType, finalType, isUnknown, neverType, resolve, type RustType, type StructType, tupleType, unify, unitType, variable, wrap } from './types.js';

/** (a struct or tuple is its fields, in the order they are declared) */
export type ConstantValue = bigint | number | boolean | ConstantValue[];
/** `i32::MAX`: a constant of a type */
export interface TypeConstant { kind: 'type-constant'; type: RustType; value: ConstantValue }
export type Binding = Local | Value | TypeConstant;

/** a block being checked: its variables, and its items when it has some */
interface Scope { locals: Map<string, Local>; module?: Module }

interface LoopScope { label?: string; type: RustType; breaks: boolean; value: boolean; inCondition?: boolean }

export class CheckState
{
    constructor(readonly cratePath: string, readonly options: CrateOptions) { }

    readonly types = new Map<unknown, RustType>();
    /** what each path stands for */
    readonly bindings = new Map<unknown, Binding>();
    crate!: Crate;
    /** the function `main` */
    main?: FunctionItem;
    scopes: Scope[] = [];
    /** where the paths of what is being checked start */
    module!: Module;
    /** what `Self` is */
    self?: StructType | undefined;
    /** in a `const fn` */
    constant = false;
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
        const from = state.scopes.length && moduleHere(state);
        if (from && !state.crate.seesType(resolve(type), from))
            context.reportRecoverableError(`the type '${show(type)}' is private`, startOf(node));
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
    let base = target;
    while (base.type === 'rust-field')
        base = base.of;
    const binding = state.bindings.get(base);
    if (binding?.kind === 'static' && binding.item.mutable)
        return;
    if (binding?.kind !== 'local')
        context.reportRecoverableError('this cannot be assigned: only variables and their fields can', startOf(target));
    // (a variable that is not `mut` can get its value later, once: that is checked where the order is known)
    else if (!binding.mutable && base !== target)
        context.reportRecoverableError(`cannot assign to a field of '${binding.name}', which is not declared as mutable`, startOf(target));
}

/** a name in a pattern that already stands for a constant or a variant is that value, not a new variable */
function bindable(name: string, state: CheckState, context: Context, at: SourceSpan): void
{
    if (name !== '_' && (state.crate.constantNamed(name, state.scopes.findLast(scope => scope.module)?.module ?? state.module) || preludeValues.has(name)))
        context.reportRecoverableError(`'${name}' is a constant or a variant here, not a new variable: such patterns are not supported`, at);
}

/** the values of the prelude a pattern can name */
const preludeValues = new Set(['None', 'Some', 'Ok', 'Err']);

function declare(state: CheckState, name: string, type: RustType, mutable: boolean, parameter: boolean): Local
{
    const local: Local = { kind: 'local', name, type, mutable, parameter };
    if (name !== '_')
        state.scopes.at(-1)!.locals.set(name, local);
    return local;
}

/** gives a pattern its type, and declares its names; `names` are those it has so far */
function checkPattern(pattern: Pattern, type: RustType, parameter: boolean, names: Set<string>, state: CheckState, context: Context): void
{
    const fail = (message: string): void => void context.reportRecoverableError(message, pattern.loc);
    if (pattern.pattern === 'any')
        return;
    if (pattern.pattern === 'name')
    {
        bindable(pattern.name, state, context, pattern.loc);
        if (names.has(pattern.name))
            fail(`identifier '${pattern.name}' is bound more than once`);
        names.add(pattern.name);
        pattern.local = declare(state, pattern.name, type, pattern.mutable, parameter);
        return;
    }
    let actual = resolve(type);
    if (pattern.path)
    {
        const wanted = structOf(pattern.path, pattern.loc, state, context);
        if (!wanted)
            return;
        if (pattern.pattern === 'tuple')
        {
            if (wanted.item.form !== 'tuple' || !resolveConstructor(pattern.path, pattern.loc, state))
                return fail(`'${wanted.name}' is not a tuple struct that can be used here`);
        }
        if (!unify(type, wanted))
            return fail(`mismatched types: expected '${show(type)}', found '${wanted.name}'`);
        actual = wanted;
    }
    else if (pattern.pattern === 'tuple' && actual.kind === 'variable' && pattern.rest === undefined)
    {
        if (!unify(actual, tupleType(pattern.elements.map(() => variable('any')))))
            return fail(`expected '${show(type)}', found a tuple`);
        actual = resolve(actual);
    }
    if (actual.kind !== 'tuple' && actual.kind !== 'struct' && actual.kind !== 'unit')
        return fail(`mismatched types: expected '${show(type)}', found a tuple or a struct`);
    const types = fieldTypes(actual);
    if (pattern.pattern === 'tuple')
    {
        const { elements, rest } = pattern;
        if (rest === undefined ? elements.length !== types.length : elements.length > types.length)
            return fail(`this pattern has ${elements.length} fields, but '${show(type)}' has ${types.length}`);
        pattern.fields = elements.map((_, index) => rest !== undefined && index >= rest ? types.length - elements.length + index : index);
    }
    else
    {
        if (new Set(pattern.names).size !== pattern.names.length)
            return fail('a field is bound more than once in this pattern');
        const fields = pattern.names.map(name => state.crate.fieldOf(actual, name, moduleHere(state), pattern.loc));
        if (fields.includes(undefined))
            return;
        if (!pattern.open && fields.length !== types.length)
            return fail(`this pattern does not mention every field of '${show(type)}'`);
        pattern.fields = fields as number[];
    }
    pattern.elements.forEach((element, index) => checkPattern(element, types[pattern.fields![index]!]!, parameter, names, state, context));
}

/** the struct a path names, or undefined after saying it names none */
function structOf(path: string[], at: SourceSpan, state: CheckState, context: Context): StructType | undefined
{
    const type = state.crate.type({ kind: 'path', name: path.join('::'), path, loc: at }, moduleHere(state), state.self);
    if (type.kind === 'struct')
        return type;
    return void context.reportRecoverableError(`expected a struct, found '${type.name}'`, at);
}

function resolveConstructor(path: string[], at: SourceSpan, state: CheckState): Constructor | undefined
{
    const binding = resolvePath(path, at, state);
    return binding?.kind === 'constructor' ? binding : undefined;
}

/** the arguments of a call, and that this function can be called here */
function checkCall(node: { args: Expression[] }, parameters: RustType[], args: RustType[], context: Context): void
{
    if (args.length !== parameters.length)
        context.reportRecoverableError(`this function takes ${parameters.length} arguments but ${args.length} were given`, startOf(node));
    else
        args.forEach((type, index) => expect(type, parameters[index]!, node.args[index], context));
}

function callable(item: FunctionItem, node: unknown, state: CheckState, context: Context): void
{
    if (state.constant && !item.constant)
        context.reportRecoverableError('a constant function can only call constant functions', startOf(node));
    if (item.unsafe && !state.unsafe)
        context.reportRecoverableError(`call to unsafe function '${item.name}' needs an 'unsafe' block`, startOf(node));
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
    const all = (nodes: Expression[]): ConstantValue[] => nodes.map(value => evaluate(value, state, context));
    if (inner.type === 'rust-unit')
        return [];
    if (inner.type === 'rust-tuple')
        return all(inner.elements);
    if (inner.type === 'rust-call' && state.bindings.get(inner.callee)?.kind === 'constructor')
        return all(inner.args);
    if (inner.type === 'rust-struct-value')
    {
        const values = all(inner.values);
        const base = inner.base && evaluate(inner.base, state, context) as ConstantValue[];
        return fieldTypes(type).map((_, index) => inner.fields!.includes(index) ? values[inner.fields!.indexOf(index)]! : base![index]!);
    }
    if (inner.type === 'rust-field')
    {
        const value = evaluate(inner.of, state, context);
        return Array.isArray(value) ? value[inner.index!]! : fail('this constant expression is not supported');
    }
    if (inner.type === 'rust-literal')
        return fit(inner.value);
    if (inner.type === 'rust-path')
    {
        const binding = state.bindings.get(inner);
        if (binding?.kind === 'constructor')
            return [];
        return binding?.kind === 'constant' ? constantValue(binding, state, context) : binding?.kind === 'type-constant' ? binding.value : fail('not a constant');
    }
    if ('overloads' in inner)
    {
        const { rule, mir } = inner.overloads[0]!.rust;
        if ('operand' in inner && rule === 'negation')
            return fit(-(evaluate(inner.operand as unknown as Expression, state, context) as number));
        if ('operand' in inner)
        {
            const operand = evaluate(inner.operand as unknown as Expression, state, context);
            return typeof operand === 'boolean' ? !operand : type.kind === 'int' ? wrap(~(operand as bigint), type.bits, type.signed) : fail('this constant expression is not supported');
        }
        const left = evaluate(inner.left as unknown as Expression, state, context);
        if (rule === 'cast')
            return convertConstant(left as bigint | number | boolean, state.typeOf(inner.left), type);
        // (the right side of `false && …` is not evaluated)
        if (rule === 'logical' && left === (mir === 'Or'))
            return left;
        const right = evaluate(inner.right as unknown as Expression, state, context);
        if (rule === 'logical')
            return right;
        if (rule === 'comparison')
            return mir === 'Eq' ? left === right : mir === 'Ne' ? left !== right : mir === 'Lt' ? left < right : mir === 'Le' ? left <= right : mir === 'Gt' ? left > right : left >= right;
        if (typeof left === 'boolean' && rule === 'bitwise')
            return mir === 'BitAnd' ? left && right as boolean : mir === 'BitOr' ? left || right as boolean : left !== right;
        if (typeof left === 'number' && typeof right === 'number' && rule === 'arithmetic')
            return fit(mir === 'Add' ? left + right : mir === 'Sub' ? left - right : mir === 'Mul' ? left * right : mir === 'Div' ? left / right : left % right);
        if (typeof left === 'bigint' && typeof right === 'bigint' && type.kind === 'int')
            switch (mir)
            {
                case 'Add': return fit(left + right);
                case 'Sub': return fit(left - right);
                case 'Mul': return fit(left * right);
                case 'Div':
                case 'Rem':
                    if (right === 0n)
                        return fail('this constant divides by zero');
                    if (right === -1n && left === -(1n << BigInt(type.bits - 1)))
                        return fail('this constant overflows its type');
                    return mir === 'Div' ? left / right : left % right;
                case 'BitAnd': return left & right;
                case 'BitOr': return left | right;
                case 'BitXor': return left ^ right;
                case 'Shl':
                case 'Shr':
                    if (right < 0n || right >= BigInt(type.bits))
                        return fail('this constant overflows its type');
                    return mir === 'Shl' ? wrap(left << right, type.bits, type.signed) : left >> right;
            }
    }
    return fail('this constant expression is not supported');
}

/** `as` on a constant */
function convertConstant(value: ConstantValue, from: RustType, to: RustType): ConstantValue
{
    if (to.kind === 'float')
    {
        const number = Number(value);
        return to.bits === 32 ? Math.fround(number) : number;
    }
    if (to.kind !== 'int' || Array.isArray(value))
        return value;
    if (from.kind !== 'float')
        return wrap(BigInt(value), to.bits, to.signed);
    // (out of range: the nearest value; NaN: 0)
    const largest = (1n << BigInt(to.bits - (to.signed ? 1 : 0))) - 1n;
    const smallest = to.signed ? -largest - 1n : 0n;
    const number = value as number;
    if (Number.isNaN(number))
        return 0n;
    if (!Number.isFinite(number))
        return number > 0 ? largest : smallest;
    const whole = BigInt(Math.trunc(number));
    return whole > largest ? largest : whole < smallest ? smallest : whole;
}

const evaluating = new Set<Constant | Static>();

export function constantValue(constant: Constant | Static, state: CheckState, context: Context): ConstantValue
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

/** gives the items of each block of a function a scope of their own, in the order they are written */
function collectBlocks(node: unknown, module: Module, path: PathElement[], crate: Crate): void
{
    if (typeof node !== 'object' || node === null)
        return;
    const block = node as Block;
    if (block.type === 'rust-block' && block.items)
    {
        const scope = block.scope = new Module('', module, path, true);
        const parts = [...block.items, ...block.statements, ...block.tail ? [block.tail] : []].sort((a, b) => startOf(a).offset! - startOf(b).offset!);
        for (const part of parts)
        {
            if (!(block.items as unknown[]).includes(part))
            {
                collectBlocks(part, scope, path, crate);
                continue;
            }
            const before = crate.functions.length;
            crate.collect([part as FunctionItem], scope);
            for (const item of crate.functions.slice(before))
                if (item.body)
                    collectBlocks(item.body, item.module!, crate.paths.get(item)!, crate);
        }
        return;
    }
    for (const [key, value] of Object.entries(node))
        if (key !== 'loc' && key !== 'module' && key !== 'scope' && key !== 'overloads' && key !== 'parenthesis')
            for (const part of Array.isArray(value) ? value : [value])
                collectBlocks(part, module, path, crate);
}

function modulesOf(module: Module): Module[]
{
    return [module, ...[...module.types.values()].flatMap(({ target, glob }) => target.kind === 'module' && target.parent === module && !glob ? modulesOf(target) : [])];
}

const moduleHere = (state: CheckState): Module => state.scopes.findLast(scope => scope.module)?.module ?? state.module;

/** what a path names: the variables and items of the blocks around it, innermost first, then those of the module */
function resolvePath(path: string[], at: SourceSpan, state: CheckState): Binding | undefined
{
    if (path.length === 1)
        for (const scope of state.scopes.toReversed())
        {
            const local = scope.locals.get(path[0]!);
            if (local)
                return local;
            if (scope.module?.values.has(path[0]!))
                break;
        }
    const constant = state.crate.typeConstant(path, moduleHere(state));
    const module = moduleHere(state);
    if (path.length === 1 && path[0] === 'Self' && state.self && state.self.item.form !== 'named')
        return { kind: 'constructor', type: state.self };
    const type = path.length > 1 ? state.crate.structNamed(path.slice(0, -1), module, state.self) : undefined;
    if (type)
        return state.crate.member(type, path.at(-1)!, module, at);
    return constant ? { kind: 'type-constant', ...constant } : state.crate.value(path, moduleHere(state), at);
}

function checkConstant(node: ConstantItem | StaticItem, state: CheckState, visit: (node: unknown) => RustType, context: Context): RustType
{
    state.module = node.module!;
    state.self = node.statementKind === 'rust-const' ? node.self : undefined;
    state.scopes = [];
    state.constant = true;
    state.unsafe = 0;
    expect(visit(node.value), node.type, node.value, context);
    return unitType;
}

export const checkPlugins = [
    check('program', (node, state, visit, context) =>
    {
        const crate = state.crate = new Crate(state.cratePath, state.options.edition, (message, at) => void context.reportRecoverableError(message, at));
        crate.collect(node.statements, crate.root);
        for (const item of [...crate.functions])
            if (item.body)
                collectBlocks(item.body, item.module!, crate.paths.get(item)!, crate);
        crate.import();
        if (context.success)
            crate.resolveStructs();
        if (!context.success)
            return unitType;
        // the types of the signatures, before anything uses them
        for (const item of crate.functions)
        {
            item.returnType = crate.type(item.returnType, item.module!, item.self);
            for (const parameter of item.parameters)
                parameter.type = crate.type(parameter.type, item.module!, item.self);
            if (item.method && !unify(item.parameters[0]!.type, item.self!))
                context.reportRecoverableError("a 'self' of another type is not supported", item.loc);
        }
        for (const constant of [...crate.constants, ...crate.statics])
        {
            constant.type = constant.item.type = crate.type(constant.item.type, constant.item.module!, constant.item.statementKind === 'rust-const' ? constant.item.self : undefined);
            if (constant.type.kind === 'never')
                context.reportRecoverableError(`a constant of type '${constant.type.name}' is not supported`, constant.item.loc);
        }
        for (const module of modulesOf(crate.root))
            for (const { target } of module.types.values())
                if (target.kind === 'alias')
                    crate.type(target.type, target.module);
        if (!context.success)
            return unitType;
        for (const item of [...crate.constants.map(({ item }) => item), ...crate.statics.map(({ item }) => item), ...crate.functions])
            visit(item);
        const main = crate.root.values.get('main')?.target;
        if (state.options.crateType === undefined || state.options.crateType === 'bin')
        {
            if (main?.kind !== 'function' || !main.item.body || main.item.parameters.length || main.item.returnType.kind !== 'unit' || main.item.module !== crate.root
                || main.item.unsafe || main.item.inline || main.item.cold)
                context.reportRecoverableError("the program needs a 'fn main()' without parameters and result", node.loc);
            else
                state.main = main.item;
        }
        for (const check of state.later)
            check();
        if (context.success)
            for (const item of [...crate.constants, ...crate.statics])
                constantValue(item, state, context);
        return unitType;
    }),

    check('rust-const', (node: ConstantItem, state, visit, context) => checkConstant(node, state, visit, context)),
    check('rust-static', (node: StaticItem, state, visit, context) => checkConstant(node, state, visit, context)),

    check('rust-fn', (node: FunctionItem, state, visit, context) =>
    {
        if (!node.body)
        {
            for (const type of [node.returnType, ...node.parameters.map(parameter => parameter.type)])
                if (bitsOf(type) === 128 || ['char', 'never', 'struct', 'tuple'].includes(type.kind))
                    context.reportRecoverableError(`'${type.name}' is not supported in a C function`, node.loc);
            return unitType;
        }
        state.module = node.module!;
        state.self = node.self;
        state.scopes = [{ locals: new Map() }];
        state.loops = [];
        state.returnType = node.returnType;
        state.constant = !!node.constant;
        state.unsafe = node.unsafe ? 1 : 0;
        const names = new Set<string>();
        for (const { pattern, type } of node.parameters)
            checkPattern(pattern, type, true, names, state, context);
        expect(visit(node.body), node.returnType, node.body.tail ?? node.body, context);
        return unitType;
    }),

    check('rust-block', (node: Block, state, visit, context) =>
    {
        state.scopes.push({ locals: new Map(), ...(node.scope ? { module: node.scope } : {}) });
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
        const { pattern } = node;
        const type = node.type ? state.crate.type(node.type, moduleHere(state), state.self) : variable('any');
        const init = node.init && visit(node.init);
        const leaves = !!init && resolve(init).kind === 'never';
        if (init)
            expect(init, type, node.init, context);
        if (pattern.pattern !== 'name' && (!init || leaves && pattern.pattern !== 'any'))
            context.reportRecoverableError("a 'let' without a value, or a name, is not supported", node.loc);
        checkPattern(pattern, type, false, new Set(), state, context);
        if (!leaves)
            state.later.push(() => isUnknown(type) && context.reportRecoverableError('type annotations needed', node.loc));
        return leaves ? neverType : unitType;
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

    check('rust-tuple', (node, _state, visit, context) =>
    {
        const types: RustType[] = node.elements.map(visit);
        if (types.some(type => resolve(type).kind === 'never'))
            context.reportRecoverableError("a tuple with a '!' is not supported", node.loc);
        return tupleType(types);
    }),

    check('rust-struct-value', (node, state, visit, context) =>
    {
        const values: RustType[] = node.values.map(visit);
        const base = node.base && visit(node.base);
        const type = structOf(node.path, node.loc, state, context);
        if (!type)
            return variable('any');
        const fail = (message: string): RustType =>
        {
            context.reportRecoverableError(message, node.loc);
            return type;
        };
        const names = node.names as string[];
        if (new Set(names).size !== names.length)
            return fail('a field is given more than once');
        const { fields } = type.item;
        const here = moduleHere(state);
        node.fields = names.map(name => state.crate.fieldOf(type, name, here, node.loc));
        if (node.fields.includes(undefined))
            return type;
        values.forEach((value, index) => expect(value, fields[node.fields[index]]!.type, node.values[index], context));
        const missing = fields.filter(field => !names.includes(field.name));
        if (!node.base)
            return missing.length ? fail(`missing fields: ${missing.map(field => field.name).join(', ')}`) : type;
        expect(base, type, node.base, context);
        for (const field of missing)
            state.crate.fieldOf(type, field.name, here, node.loc);
        return type;
    }),

    check('rust-field', (node, state, visit, context) =>
    {
        const type = resolve(visit(node.of));
        if (type.kind === 'variable')
        {
            context.reportRecoverableError(type.of === 'any' ? 'type annotations needed' : `'${type.name}' has no fields`, startOf(node));
            return variable('any');
        }
        const index = state.crate.fieldOf(type, node.name, moduleHere(state), node.loc);
        if (index === undefined)
            return variable('any');
        node.index = index;
        return fieldTypes(type)[index]!;
    }),

    check('rust-method', (node, state, visit, context) =>
    {
        const type = resolve(visit(node.receiver));
        const args: RustType[] = node.args.map(visit);
        const found = type.kind === 'struct' ? state.crate.member(type, node.name, moduleHere(state), node.loc) : undefined;
        if (found?.kind !== 'function' || !found.item.method)
        {
            context.reportRecoverableError(`no method '${node.name}' on type '${show(type)}' that is supported`, startOf(node));
            return variable('any');
        }
        state.bindings.set(node, found);
        callable(found.item, node, state, context);
        checkCall(node, found.item.parameters.slice(1).map(parameter => parameter.type), args, context);
        return found.item.returnType;
    }),

    check('rust-path', (node, state, _visit, context) =>
    {
        const name = node.path.join('::');
        const binding = resolvePath(node.path, node.loc, state);
        if (binding)
            state.bindings.set(node, binding);
        if (binding?.kind === 'static')
        {
            if (binding.item.mutable && !state.unsafe)
                context.reportRecoverableError(`use of the mutable static '${name}' needs an 'unsafe' block`, node.loc);
            if (state.constant)
                context.reportRecoverableError(`a constant function cannot use the static '${name}'`, node.loc);
        }
        if ((binding?.kind === 'function' || binding?.kind === 'library') && !state.callees.has(node))
            context.reportRecoverableError(`a function used as a value is not supported: '${name}'`, node.loc);
        if (binding?.kind === 'constructor' && binding.type.item.form === 'tuple' && !state.callees.has(node))
            context.reportRecoverableError(`a struct used as a function is not supported: '${name}'`, node.loc);
        return binding && 'type' in binding ? binding.type : variable('any');
    }),

    check('rust-call', (node, state, visit, context) =>
    {
        state.callees.add(node.callee);
        visit(node.callee);
        const binding = state.bindings.get(node.callee);
        const args: RustType[] = node.args.map(visit);
        if (binding?.kind === 'constructor' && binding.type.item.form === 'tuple')
        {
            checkCall(node, fieldTypes(binding.type), args, context);
            return binding.type;
        }
        if (binding?.kind !== 'function' && binding?.kind !== 'library')
        {
            if (binding)
                context.reportRecoverableError('this is not a function', startOf(node));
            return variable('any');
        }
        const [parameters, returnType] = binding.kind === 'function'
            ? [binding.item.parameters.map(parameter => parameter.type), binding.item.returnType] : [binding.parameters, binding.returnType];
        if (binding.kind === 'function')
            callable(binding.item, node, state, context);
        else if (state.constant)
            context.reportRecoverableError('a constant function can only call constant functions', startOf(node));
        checkCall(node, parameters, args, context);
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
            const target = state.crate.type(node.right as unknown as RustType, moduleHere(state), state.self);
            node.right = target as unknown as Binary['right'];
            const from = resolve(left);
            const numeric = ['int', 'float'];
            const allowed = numeric.includes(target.kind) && isOneOf(left, numeric)
                || target.kind === 'int' && isOneOf(left, ['bool', 'char']) || target.kind === 'char' && (from.name === 'u8' || isOneOf(left, ['char']))
                || target.kind === from.kind && ['bool', 'char'].includes(target.kind);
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
export const checkRoot = (cratePath: string, options: CrateOptions) => new RustPhaseRoot('inferType', () => new CheckState(cratePath, options), false);
