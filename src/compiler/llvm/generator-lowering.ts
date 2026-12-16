/**
 * `function*` and `async function` as state machines (an `async` one is cut at each `await`, run by an `AsyncTask`).
 * Each generator gets a class (`__Gen_name`, not generic: its element type is written in)
 * and its function becomes:
 *
 *     let __state = 0; let <locals alive across a yield>;
 *     return new __Gen_name((__self) => { __dispatch: while (true) { if (__state === 0) {..} .. return false; } });
 *
 * The step closure runs from the current state to the next `yield`, stores the value and answers true. Statements that
 * do not contain a `yield` are kept as written; those that do are cut into states.
 * Runs after type inference (the hoisted locals need their types) and before the backend infers types again.
 */
import { Parser, ParseContext, StringCursor } from '../../parser/parser.js';
import type { CompilationOptions } from '../types.js';
import { generatorClassName } from '../semantic/plugins/type-inference/generator.js';
import { irKind } from '../../llvm-adapter/llvm-ir-ast.js';

type Node = Record<string, any>;
type Types = { getType(node: unknown): any };

export class GeneratorLoweringError extends Error
{
    constructor(message: string, public readonly node: Node) { super(message); }
}

/** parses the statements of a template with the compilation's own parser (registered with the loader) */
export function parseTemplate(options: CompilationOptions<any>, text: string): Node[]
{
    // (by key: `.parse` on the typed table reads as a member of its mapped type)
    const registries: any = options.loader.phasedRegistries;
    const registered: unknown[] = registries['parse']?.pluginList() ?? [];
    const parser: Parser<any> | undefined = registered.find(plugin => plugin instanceof Parser) as Parser<any> | undefined;
    if (!parser)
        throw new Error('No parser to read the templates with');
    const context = new ParseContext('<template>');
    const result = parser.parseProgram(new StringCursor(text), context);
    if (!result.success || !result.output)
        throw new Error(`Invalid template: ${text}: ${context.diagnostics.map(diagnostic => diagnostic.message).join('; ')}`);
    return (result.output as unknown as { statements: Node[] }).statements;
}

/** replaces, anywhere under `root`, the objects `match` recognizes */
function substitute(root: unknown, match: (node: Node) => unknown, seen = new Set<unknown>()): void
{
    if (!root || typeof root !== 'object' || seen.has(root))
        return;
    seen.add(root);
    // the members of an object type are a `Map`
    if (root instanceof Map)
    {
        for (const [key, value] of root)
        {
            const replacement = match(value as Node);
            if (replacement !== undefined)
                root.set(key, replacement);
            else
                substitute(value, match, seen);
        }
        return;
    }
    const record = root as Node;
    for (const key of Object.keys(record))
    {
        const value = record[key];
        if (!value || typeof value !== 'object')
            continue;
        const replacement = match(value as Node);
        if (replacement !== undefined)
            record[key] = replacement;
        else
            substitute(value, match, seen);
    }
}

/** one statement from a template, `__E` standing for `expression` and `__N` for the name `name` */
function statement(options: CompilationOptions<any>, text: string, expression?: unknown, name?: string): Node
{
    const holder = { statements: parseTemplate(options, text) };
    substitute(holder, node => node.type === 'param' && node.name === '__E' ? expression
        : node.type === 'param' && node.name === '__N' ? Object.assign(node, { name }) : undefined);
    return holder.statements[0]!;
}

function errorType(): unknown
{
    return ({ kind: 'typeRef', name: 'Error', typeArgs: [] });
}

function isAwait(node: Node): boolean
{
    return node['type'] === 'unary' && node['operator'] === 'await';
}

/** does `node` contain a `yield` or an `await` of this function (not of a function nested in it)? */
function yields(node: unknown, seen: Set<object> = new Set()): boolean
{
    if (Array.isArray(node))
        return node.some(item => yields(item, seen));
    // (some properties hold types, which refer to themselves)
    if (!node || typeof node !== 'object' || seen.has(node))
        return false;
    seen.add(node);
    const record = node as Node;
    if (record['statementKind'] === 'yield' || isAwait(record))
        return true;
    if (record['type'] === 'function-declaration')
        return false;
    return Object.keys(record).some(key => key !== 'loc' && key !== 'declaredType' && key !== 'elementType' && key !== 'awaitedType' && key !== 'castType' && yields(record[key], seen));
}

/** the keys of a node that hold types or positions: nothing to rename there */
const notCode = new Set(['loc', 'declaredType', 'elementType', 'awaitedType', 'castType', 'synthesizedType', 'returnType'])

/** does this node declare `name` for what is inside it (a parameter, a `const` of its block, a loop or `catch` variable)? */
function redeclares(record: Node, name: string): boolean
{
    return record['parameters']?.some?.((parameter: Node) => parameter?.['name'] === name)
        || record['variable'] === name || record['catchVariable'] === name
        || record['statements']?.some?.((child: Node) => child?.['statementKind'] === 'variable-declaration' && child['name'] === name);
}

/** the references to `from` under `node` become references to `to`, up to what declares `from` again */
function rename(node: unknown, from: string, to: string, seen: Set<object> = new Set()): void
{
    if (!node || typeof node !== 'object' || seen.has(node))
        return;
    seen.add(node);
    if (Array.isArray(node))
    {
        for (const item of node)
            rename(item, from, to, seen);
        return;
    }
    const record = node as Node;
    if (record['type'] === 'param' && record['name'] === from)
        record['name'] = to;
    if (redeclares(record, from))
        return;
    for (const key of Object.keys(record))
        if (!notCode.has(key))
            rename(record[key], from, to, seen);
}

/**
 * The state machine holds every local of the function side by side: a `const` declared again in another block (of a
 * different type, maybe) gets a name of its own, with what refers to it.
 */
function separateLocals(node: unknown, declared: Set<string> = new Set(), seen: Set<object> = new Set()): void
{
    if (!node || typeof node !== 'object' || seen.has(node))
        return;
    seen.add(node);
    if (Array.isArray(node))
    {
        for (let index = 0; index < node.length; index++)
        {
            const child = node[index] as Node | undefined;
            const name = child?.['statementKind'] === 'variable-declaration' ? child['name'] : undefined;
            if (typeof name === 'string')
            {
                if (declared.has(name))
                {
                    let other = 2;
                    while (declared.has(`${name}__${other}`))
                        other++;
                    const renamed = `${name}__${other}`;
                    child!['name'] = renamed;
                    // (from its own initializer on: a closure there may call itself)
                    const references = new Set<object>();
                    for (let after = index; after < node.length; after++)
                        rename(after === index ? child!['initializer'] : node[after], name, renamed, references);
                    declared.add(renamed);
                }
                else
                    declared.add(name);
            }
            separateLocals(child, declared, seen);
        }
        return;
    }
    const record = node as Node;
    // (a nested function has locals of its own)
    if (record['type'] === 'function-declaration')
        return;
    for (const key of Object.keys(record))
        if (!notCode.has(key))
            separateLocals(record[key], declared, seen);
}

/** a `finally` that is cut into states: whatever leaves its `try` notes why, runs it, and then goes on */
interface Finally
{
    id: number;
    state: number;
    /** the jumps through it, by completion code minus 3 */
    jumps: { kind: 'break' | 'continue'; loop: Loop }[];
    returns: boolean;
}

interface Loop
{
    /** how many cut `finally` blocks enclose the loop */
    finallies: number;
    label: string | undefined;
    breakTo: number;
    continueTo: number;
    /** a cut `switch`: `break` leaves it, `continue` goes to the loop around it */
    isSwitch?: boolean;
}

class StateMachine
{
    private readonly states: Node[][] = [[]];
    /** the state being written; -1 after a jump (what follows cannot run) */
    private current = 0;
    private temporaries = 0;
    private readonly loops: Loop[] = [];
    private readonly finallies: Finally[] = [];
    /** per state: the state an exception thrown there goes to (-1: out of the function) */
    private readonly handlers: number[] = [-1];
    /** the handler of the states being created */
    private handler = -1;
    readonly locals = new Map<string, unknown>();

    constructor(private readonly options: CompilationOptions<any>, private readonly types: Types, private readonly isAsync: boolean) { }

    /** leaving the function: an `async` one settles its promise with what it returns */
    private finish(value?: unknown): Node
    {
        const done = statement(this.options, '{ __state = -1; return false; }');
        if (this.isAsync)
            done['statements'].unshift(value === undefined
                ? statement(this.options, '__self.promise.__resolve(undefined);')
                : statement(this.options, '__self.promise.__resolve(__E);', value));
        else if (value !== undefined)
            done['statements'].unshift(statement(this.options, '__E;', value));
        return done;
    }

    /** cuts the state at every `await` under `holder[key]`, leaving the awaited value in a local in its place */
    private extract(holder: Node, key: string): void
    {
        const node = holder[key];
        if (!node || typeof node !== 'object' || node.type === 'function-declaration' || !yields(node))
            return;
        // an `await` in an operand that only runs sometimes: written as an `if`, so the states follow the choice
        // (`a ?? b` is written as `a ? a : b`, with one node in both places)
        const shared = node.type === 'ternary' && node.second === node.first;
        const logical = node.type === 'binary' && ['&&', '||', '??'].includes(node.operator);
        if (node.type === 'ternary' && (!shared && yields(node.second) || yields(node.third)) || logical && yields(node.right))
        {
            holder[key] = this.choose(node, shared);
            return;
        }
        for (const child of Object.keys(node))
            if (child !== 'loc' && child !== 'awaitedType' && child !== 'castType' && !(shared && child === 'second'))
                this.extract(node, child);
        if (shared)
            node.second = node.first;
        if (!isAwait(node))
            return;
        const local = `__awaited${this.temporaries++}`;
        const type = node.awaitedType;
        this.hoist(local, type ?? { kind: 'primitive', name: 'any' }, node);
        const resume = this.newState();
        this.add(statement(this.options, '__self.suspend(__E);', node.operand), statement(this.options, `{ __state = ${resume}; return true; }`));
        this.current = resume;
        // a rejected promise throws where it is awaited
        this.add(statement(this.options, 'if (__self.failed) { throw (__self.received as Error); }'));
        let received = statement(this.options, `${local} = __self.received;`);
        if (type)
        {
            received = statement(this.options, `${local} = __self.received as __T;`);
            substitute(received, named('__T', type));
        }
        this.add(received);
        holder[key] = statement(this.options, `${local};`)['expression'];
    }

    /** `c ? a : b`, `a && b`, `a || b` or `a ?? b` with an `await` in an operand that may not run: the chosen one goes into a local, under an `if` */
    private choose(node: Node, shared: boolean): unknown
    {
        const id = this.temporaries++;
        const widened = (type: any) => type?.kind === 'literal' ? type.parent : type;
        const type = widened(this.types.getType(node));
        const nothing = type?.kind === 'primitive' && type.name === 'void';
        const result = `__chosen${id}`;
        if (!nothing)
            this.hoist(result, type, node);
        const into = (operand: unknown) => nothing ? statement(this.options, '__E;', operand) : this.assign(result, operand);
        const read = (name: string) => statement(this.options, `${name};`)['expression'];
        if (node.type === 'ternary' && !shared)
        {
            const choice = statement(this.options, 'if (__E) { } else { }', node.first);
            choice.thenBranch = into(node.second);
            choice.elseBranch = into(node.third);
            this.write(choice);
        }
        else
        {
            const first = shared ? node.first : node.left;
            const left = `__left${id}`;
            this.hoist(left, widened(this.types.getType(first)), node);
            this.write(this.assign(left, first));
            if (!nothing)
                this.write(into(read(left)));
            const operator = shared ? '??' : node.operator;
            const choice = statement(this.options, operator === '&&' ? `if (${left}) { }`
                : operator === '||' ? `if (!${left}) { }` : `if (${left} === undefined || ${left} === null) { }`);
            choice.thenBranch = into(shared ? node.third : node.right);
            this.write(choice);
        }
        return nothing ? statement(this.options, 'undefined;')['expression'] : read(result);
    }

    private add(...statements: Node[]): void
    {
        if (this.current >= 0)
            this.states[this.current]!.push(...statements);
    }

    private newState(): number
    {
        this.handlers.push(this.handler);
        return this.states.push([]) - 1;
    }

    get catches(): boolean
    {
        return this.handlers.some(handler => handler >= 0);
    }

    /** `return`, `break` or `continue` out of the states: through the `finally` blocks in the way */
    private leave(kind: 'return' | 'break' | 'continue', loop?: Loop, value?: unknown): Node
    {
        const through = this.finallies.length > (loop?.finallies ?? 0) ? this.finallies.at(-1) : undefined;
        if (!through)
            return kind === 'return' ? this.finish(value) : this.jump(kind === 'break' ? loop!.breakTo : loop!.continueTo);
        let code = 2;
        if (kind === 'return')
            through.returns = true;
        else
            code = 3 + through.jumps.push({ kind, loop: loop! }) - 1;
        const block = statement(this.options, `{ __completion${through.id} = ${code}; __state = ${through.state}; continue __dispatch; }`);
        if (kind === 'return' && value !== undefined)
            block['statements'].unshift(statement(this.options, '__returned = __E;', value));
        if (kind === 'return')
            this.hoist('__returned', { kind: 'primitive', name: 'any' }, block);
        return block;
    }

    private jump(state: number): Node
    {
        return statement(this.options, `{ __state = ${state}; continue __dispatch; }`);
    }

    private goto(state: number): void
    {
        this.add(this.jump(state));
        this.current = -1;
    }

    /** `if (<condition>) goto then; else goto otherwise;` (no condition: always `then`) */
    private branch(condition: unknown, then: number, otherwise: number): void
    {
        if (condition === undefined)
            return this.goto(then);
        this.add(statement(this.options, `if (__E) { __state = ${then}; continue __dispatch; } else { __state = ${otherwise}; continue __dispatch; }`, condition));
        this.current = -1;
    }

    private hoist(name: string, type: any, node: Node): void
    {
        if (!type)
            throw new GeneratorLoweringError(`Cannot tell the type of '${name}', which has to live across 'yield'`, node);
        const known = this.locals.get(name) as any;
        if (known && known !== type && (irKind(known) !== irKind(type) || known.name !== type.name))
            throw new GeneratorLoweringError(`A generator cannot yet declare '${name}' twice with different types`, node);
        this.locals.set(name, type);
    }

    private assign(name: string, value: unknown): Node
    {
        return statement(this.options, '__N = __E;', value, name);
    }

    private declare(node: Node): void
    {
        const awaited = node['initializer'] && isAwait(node['initializer']) ? node['initializer'].awaitedType : undefined;
        if (node['initializer'])
            this.extract(node, 'initializer');
        let type = awaited ?? this.types.getType(node);
        if (type?.kind === 'literal')
            type = type.parent;
        this.hoist(node['name'], node['declaredType'] ?? type, node);
        if (node['initializer'])
            this.add(this.assign(node['name'], node['initializer']));
    }

    /** a statement without `yield`, kept as it is except for the jumps that leave the states */
    private keep(node: Node, nested: { loop: boolean; breakable: boolean; labels: string[] }): Node
    {
        const kind = node['statementKind'];
        if (kind === 'return')
            return this.leave('return', undefined, node['value']);
        if (kind === 'break' || kind === 'continue')
        {
            const label = node['label'] as string | undefined;
            if (label !== undefined ? nested.labels.includes(label) : kind === 'break' ? nested.breakable : nested.loop)
                return node;
            let at = this.loops.length - 1;
            // (a loop: the dialect's arrays have no `findLast`)
            while (at >= 0 && (label !== undefined ? this.loops[at]!.label !== label : kind === 'continue' && this.loops[at]!.isSwitch))
                at--;
            const target = at < 0 ? undefined : this.loops[at];
            return target ? this.leave(kind, target) : node;
        }
        const isLoop = kind === 'for' || kind === 'while' || kind === 'do-while';
        const inside = {
            loop: nested.loop || isLoop,
            breakable: nested.breakable || isLoop || kind === 'switch',
            labels: node['label'] ? [...nested.labels, node['label']] : nested.labels,
        };
        const visit = (value: unknown): unknown =>
        {
            if (Array.isArray(value))
                return value.map(visit);
            if (!value || typeof value !== 'object')
                return value;
            const record = value as Node;
            if (record['statementKind'])
                return this.keep(record, inside);
            // the cases of a `switch` and the `catch` clause are not statements but hold some
            if (record['statements'] || record['consequent'] || record['body'] && !record['type'])
                for (const key of Object.keys(record))
                    record[key] = visit(record[key]);
            return record;
        };
        if (kind !== 'expression')
            for (const key of Object.keys(node))
                if (key !== 'loc' && key !== 'castType')
                    node[key] = visit(node[key]);
        return node;
    }

    write(node: Node): void
    {
        const kind = node['statementKind'];
        if (kind === 'variable-declaration')
            return this.declare(node);
        if (kind === 'block')
        {
            for (const child of node['statements'] as Node[])
                this.write(child);
            return;
        }
        // the awaits of a statement that evaluates them exactly once, before anything else it does
        if (kind === 'expression' || kind === 'return' || kind === 'yield' || kind === 'if' || kind === 'switch')
        {
            const key = kind === 'expression' || kind === 'switch' ? 'expression' : kind === 'if' ? 'condition' : 'value';
            this.extract(node, key);
        }
        if (kind === 'break' || kind === 'continue' || kind === 'return')
        {
            this.add(this.keep(node, { loop: false, breakable: false, labels: [] }));
            this.current = -1;
            return;
        }
        if (!yields(node))
            return this.add(this.keep(node, { loop: false, breakable: false, labels: [] }));

        switch (kind)
        {
            case 'expression':
                // its `await`s are out: what is left runs in one go
                return this.add(node);
            case 'yield':
                {
                    const resume = this.newState();
                    this.add(statement(this.options, '__self.value = __E;', node['value']), statement(this.options, `{ __state = ${resume}; return true; }`));
                    this.current = resume;
                    return;
                }
            case 'if':
                {
                    const then = this.newState(), otherwise = this.newState(), after = this.newState();
                    this.branch(node['condition'], then, otherwise);
                    for (const [state, body] of [[then, node['thenBranch']], [otherwise, node['elseBranch']]] as [number, Node | undefined][])
                    {
                        this.current = state;
                        if (body)
                            this.write(body);
                        this.goto(after);
                    }
                    this.current = after;
                    return;
                }
            case 'try':
                return this.tryStatement(node);
            case 'switch':
                return this.switchStatement(node);
            case 'while':
            case 'do-while':
                {
                    const test = this.newState(), body = this.newState(), after = this.newState();
                    this.goto(kind === 'while' ? test : body);
                    this.current = test;
                    this.extract(node, 'condition');
                    this.branch(node['condition'], body, after);
                    this.loop(node, body, { breakTo: after, continueTo: test }, test);
                    this.current = after;
                    return;
                }
            case 'for':
                return node['loopType'] === 'of' || node['loopType'] === 'for-of' ? this.forOf(node) : this.forLoop(node);
            default:
                throw new GeneratorLoweringError(`'${this.isAsync ? 'await' : 'yield'}' inside '${kind}' is not supported yet`, node);
        }
    }

    /** the `switch` itself only picks the state of a case; each body is written as states, running on into the next */
    private switchStatement(node: Node): void
    {
        const cases = node['cases'] as Node[];
        // type inference may have written `subject === value` over a case: what was written is typed again, against the subject as it is now
        for (const entry of cases)
            entry['pattern'] = entry['writtenPattern'] ?? entry['pattern'];
        if (cases.some(entry => yields(entry['pattern'])))
            throw new GeneratorLoweringError(`'${this.isAsync ? 'await' : 'yield'}' inside a 'case' is not supported yet`, node);
        const after = this.newState();
        const states: number[] = [];
        for (let i = 0; i < cases.length; i++)
            states.push(this.newState());
        const fallback = node['defaultCase'] ? this.newState() : after;
        const bodies = cases.map(entry => entry['body'] as Node[]);
        for (let i = 0; i < cases.length; i++)
            cases[i]!['body'] = [this.jump(states[i]!)];
        const otherwise = node['defaultCase'] as Node[] | undefined;
        node['defaultCase'] = [this.jump(fallback)];
        this.add(node);
        this.current = -1;

        this.loops.push({ label: node['label'], finallies: this.finallies.length, breakTo: after, continueTo: -1, isSwitch: true });
        for (let i = 0; i < cases.length; i++)
        {
            this.current = states[i]!;
            for (const child of bodies[i]!)
                this.write(child);
            this.goto(cases[i]!['arrow'] ? after : i + 1 < cases.length ? states[i + 1]! : fallback);
        }
        if (otherwise)
        {
            this.current = fallback;
            for (const child of otherwise)
                this.write(child);
            this.goto(after);
        }
        this.loops.pop();
        this.current = after;
    }

    private tryStatement(node: Node): void
    {
        const outer = this.handler;
        const after = this.newState();
        const record: Finally | undefined = node['finallyBody'] ? { id: this.temporaries++, state: this.newState(), jumps: [], returns: false } : undefined;
        // an exception on its way through the `finally`
        let rethrow = outer;
        if (record)
        {
            this.hoist(`__completion${record.id}`, { kind: 'primitive', name: 'number' }, node);
            this.hoist(`__thrown${record.id}`, errorType(), node);
            rethrow = this.newState();
            this.finallies.push(record);
        }
        this.handler = rethrow;
        const caught = node['catchBody'] ? this.newState() : undefined;
        this.handler = caught ?? rethrow;
        const body = this.newState();
        const completed = (): void =>
        {
            if (record)
                this.add(statement(this.options, `__completion${record.id} = 0;`));
            this.goto(record ? record.state : after);
        };

        this.goto(body);
        this.current = body;
        this.write(node['body']);
        completed();

        this.handler = rethrow;
        if (caught !== undefined)
        {
            this.current = caught;
            const variable = node['catchVariable'] as string | undefined;
            if (variable)
            {
                this.hoist(variable, errorType(), node);
                this.add(statement(this.options, `${variable} = __error;`));
            }
            this.write(node['catchBody']);
            completed();
        }

        this.handler = outer;
        if (record)
        {
            this.finallies.pop();
            this.current = rethrow;
            this.add(statement(this.options, `__thrown${record.id} = __error;`), statement(this.options, `__completion${record.id} = 1;`));
            this.goto(record.state);

            this.current = record.state;
            this.write(node['finallyBody']);
            // what brought execution here goes on
            const when = (code: number, then: Node): Node =>
            {
                const test = statement(this.options, `if (__completion${record.id} === ${code}) { }`);
                test['thenBranch'].statements.push(then);
                return test;
            };
            this.add(when(1, statement(this.options, `throw __thrown${record.id};`)));
            if (record.returns)
                this.add(when(2, this.leave('return', undefined, statement(this.options, '__returned;')['expression'])));
            record.jumps.forEach((jump, index) => this.add(when(3 + index, this.leave(jump.kind, jump.loop))));
            this.goto(after);
        }
        this.current = after;
    }

    /** the body of a loop, in state `body`, going to `next` when it completes */
    private loop(node: Node, body: number, targets: { breakTo: number; continueTo: number }, next: number): void
    {
        this.loops.push({ label: node['label'], finallies: this.finallies.length, ...targets });
        this.current = body;
        this.write(node['body']);
        this.goto(next);
        this.loops.pop();
    }

    private forLoop(node: Node): void
    {
        if (node['initializer'])
            this.write(node['initializer']);
        const test = this.newState(), body = this.newState(), increment = this.newState(), after = this.newState();
        this.goto(test);
        this.current = test;
        this.extract(node, 'condition');
        this.branch(node['condition'], body, after);
        this.loop(node, body, { breakTo: after, continueTo: increment }, increment);
        this.current = increment;
        if (node['increment'])
            this.extract(node, 'increment');
        if (node['increment'])
            this.add(statement(this.options, '__E;', node['increment']));
        this.goto(test);
        this.current = after;
    }

    private forOf(node: Node): void
    {
        this.extract(node, 'iterable');
        const iterable = node['iterable'];
        const iterableType = this.types.getType(iterable);
        const element = node['elementType'];
        const name = node['variable'] as string;
        const id = this.temporaries++;
        this.hoist(name, element, node);
        const iterator = iterableType?.kind === 'class' && iterableType.native === false && iterableType.name !== 'Array' ? iterableType.instanceType.properties.get('__iterator')?.type : undefined;
        const source = `__source${id}`, index = `__index${id}`;
        this.hoist(source, iterator?.returnType ?? iterableType, node);
        const test = this.newState(), body = this.newState(), increment = this.newState(), after = this.newState();
        if (iterator)
            this.add(statement(this.options, `${source} = __E.__iterator();`, iterable));
        else
        {
            this.hoist(index, { kind: 'primitive', name: 'number' }, node);
            this.add(this.assign(source, iterable), statement(this.options, `${index} = 0;`));
        }
        this.goto(test);
        this.current = test;
        if (iterator)
            this.add(
                statement(this.options, `const __result${id} = ${source}.next();`),
                statement(this.options, `if (__result${id}.done) { __state = ${after}; continue __dispatch; }`),
                statement(this.options, `${name} = __result${id}.value;`),
                this.jump(body));
        else
            this.add(
                statement(this.options, `if (${index} >= ${source}.length) { __state = ${after}; continue __dispatch; }`),
                statement(this.options, `${name} = ${source}[${index}];`),
                this.jump(body));
        this.current = -1;
        this.loop(node, body, { breakTo: after, continueTo: increment }, increment);
        this.current = increment;
        if (!iterator)
            this.add(statement(this.options, `${index} = ${index} + 1;`));
        this.goto(test);
        this.current = after;
    }

    dispatch(): Node[]
    {
        this.add(this.finish());
        return this.states.map((body, state) =>
        {
            const test = statement(this.options, `if (__state === ${state}) { }`);
            if (this.catches)
                test['thenBranch'].statements.push(statement(this.options, `__catch = ${this.handlers[state]};`));
            test['thenBranch'].statements.push(...body);
            return test;
        });
    }
}

/** replaces the expression statement `marker;` found under `root` by `statements` */
function fill(root: unknown, marker: string, statements: Node[], seen = new Set<unknown>()): void
{
    if (!root || typeof root !== 'object' || seen.has(root))
        return;
    seen.add(root);
    if (Array.isArray(root))
    {
        const index = root.findIndex(node => node?.statementKind === 'expression' && node.expression?.name === marker);
        if (index >= 0)
            root.splice(index, 1, ...statements);
    }
    for (const value of Object.values(root as Node))
        fill(value, marker, statements, seen);
}

function named(name: string, type: unknown): (node: Node) => unknown
{
    return (node: Node): unknown => node['kind'] === 'typeRef' && node['name'] === name ? type : undefined;
}

/**
 * The class of the generator `functionName`. It is built (and inferred, so that it is a registered class like any
 * other) while the generator is typed; the lowering only has to put it in the module.
 */
export function generatorClass(options: CompilationOptions<any>, functionName: string, element: unknown): Node
{
    const className = generatorClassName(functionName);
    const [declaration] = parseTemplate(options, `class ${className} {
        value: __Y;
        __step: (self: ${className}) => boolean;
        __done: boolean;
        constructor(step: (self: ${className}) => boolean) { this.__step = step; this.__done = false; }
        __iterator(): ${className} { return this; }
        next(): { done: boolean; value: __Y } { if (!this.__done) { this.__done = !this.__step(this); } return { done: this.__done, value: this.value }; }
    }`);
    substitute(declaration, named('__Y', element));
    return declaration!;
}

/** rewrites the body of the generator or `async` function `fn`, just inferred (`types` knows its locals), in place */
export function lowerGenerator(fn: Node, options: CompilationOptions<any>, types: Types): void
{
    const isAsync = !fn['isGenerator'];
    const className = isAsync ? 'AsyncTask' : generatorClassName(fn['name']);

    separateLocals(fn['body'].statements, new Set((fn['parameters'] as Node[] | undefined)?.map(parameter => parameter['name'])));
    const machine = new StateMachine(options, types, isAsync);
    for (const child of fn['body'].statements as Node[])
        machine.write(child);
    const states = machine.dispatch();

    const body = parseTemplate(options, `function __template(): void {
        let __state = 0;
        ${machine.catches ? 'let __catch = -1; let __error: Error;' : ''}
        __HOIST;
        return new ${className}((__self: ${className}): boolean => {
            __dispatch: while (true) { ${machine.catches
                // an exception inside a cut `try` resumes at its handler
                ? 'try { __STATES; return false; } catch (__caught) { if (__catch < 0) { throw __caught; } __error = __caught; __state = __catch; }'
                : '__STATES; return false;'} }
            return false;
        })${isAsync ? '.start()' : ''};
    }`)[0]!;
    const template = (body['expression'] ?? body)['body'];
    const hoisted = [...machine.locals].map(([name, type]) =>
    {
        const local = statement(options, 'let __local: __T;');
        Object.assign(local, { name, declaredType: type });
        return local;
    });
    fill(template, '__HOIST', hoisted);
    fill(template, '__STATES', states);

    fn['body'] = template;
    fn['returnType'] = { kind: 'typeRef', name: isAsync ? 'Promise' : className, typeArgs: [] };
    delete fn['isGenerator'];
    delete fn['isAsync'];
}

/** puts the class of each (already rewritten) top-level generator of a module before it */
export function addGeneratorClasses(program: Node): void
{
    const statements = program['statements'] as Node[];
    for (let index = 0; index < statements.length; index++)
    {
        const top = statements[index]!;
        const inner = top['statementKind'] === 'export-declaration' ? top['declaration'] : top;
        const fn = inner?.['statementKind'] === 'expression' ? inner['expression'] : inner;
        if (fn?.['type'] === 'function-declaration' && fn['generatorClass'])
        {
            statements.splice(index++, 0, fn['generatorClass']);
            delete fn['generatorClass'];
        }
    }
}
