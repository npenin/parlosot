/**
 * Function declarations inside a function or a block: `function f() {}` there is a closure value bound to `f` for the
 * whole of its statement list, as in JavaScript (where the declaration is hoisted to the start of its scope). After
 * parsing, each such declaration becomes `const f = <the function as a value>` in its statement list: after the
 * declarations of the list that it refers to (so it can capture them), but not after a statement that uses it. The
 * top-level functions of a module are left alone: the inference already hoists their signatures.
 *
 * A function that calls a sibling declared further down is put after it (it captures the sibling's binding);
 * siblings that call each other keep the order they were written in.
 */
import { CallExpression } from '../../../parser/expressions/call-expression.js';
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';
import type { Statement } from '../../../parser/statements/index.js';

type Node = Record<string, unknown>;

/** properties that hold types, positions or parse metadata, not code */
const notCode = new Set(['loc', 'overloads', 'declaredType', 'returnType', 'generic', 'types', 'implements', 'typeArgs', 'typeArguments']);

let nextFunctionValue = 0;

function isNode(value: unknown): value is Node
{
    return typeof value === 'object' && value !== null;
}

/** the function declared by a statement (`function f() {}`, possibly held by an expression statement) */
function declaredFunction(statement: unknown): Node | undefined
{
    if (!isNode(statement))
        return undefined;
    const candidate = statement.statementKind === 'expression' && isNode(statement.expression) ? statement.expression : statement;
    return candidate.type === 'function-declaration' && typeof candidate.name === 'string' && !candidate.name.startsWith('anonymous<')
        && isNode(candidate.body) && Array.isArray(candidate.parameters) ? candidate : undefined;
}

/** the names `node` refers to (identifiers and callees), nested functions included */
export function referencedNames(node: unknown, names: Set<string>, seen = new Set<object>()): Set<string>
{
    if (!isNode(node) || seen.has(node))
        return names;
    seen.add(node);
    if (Array.isArray(node))
    {
        for (const item of node)
            referencedNames(item, names, seen);
        return names;
    }
    if (node.type === 'param' && typeof node.name === 'string')
        names.add(node.name);
    // `new C()`: the class may be one of the list's own (a value, when it captures)
    const constructed = (node.callExpression as { method?: { value?: unknown; name?: unknown } } | undefined)?.method;
    if (constructed && typeof (constructed.name ?? constructed.value) === 'string')
        names.add((constructed.name ?? constructed.value) as string);
    for (const key of Object.keys(node))
        if (!notCode.has(key))
            referencedNames(node[key], names, seen);
    return names;
}

/** callees first: a function comes after the siblings it refers to, unless they refer back to it */
function orderByReferences(functions: Node[]): Node[]
{
    const byName = new Map(functions.map(fn => [fn.name as string, fn]));
    const references = new Map(functions.map(fn => [fn, [...referencedNames(fn.body, new Set())].filter(name => name !== fn.name && byName.has(name)).map(name => byName.get(name)!)]));
    const ordered: Node[] = [];
    const state = new Map<Node, 'visiting' | 'done'>();
    const place = (fn: Node): void =>
    {
        if (state.has(fn))
            return;
        state.set(fn, 'visiting');
        for (const callee of references.get(fn)!)
            // (a cycle: the one being placed stays where it was written)
            if (state.get(callee) !== 'visiting')
                place(callee);
        state.set(fn, 'done');
        ordered.push(fn);
    };
    for (const fn of functions)
        place(fn);
    return ordered;
}

/** turns the function declarations of `statements` into hoisted `const` bindings */
function hoistIn(statements: unknown[]): void
{
    const functions: Node[] = [];
    for (let i = 0; i < statements.length; i++)
    {
        const fn = declaredFunction(statements[i]);
        if (!fn)
            continue;
        functions.push(fn);
        statements.splice(i--, 1);
    }
    if (!functions.length)
        return;
    const bindings = orderByReferences(functions).map(fn =>
    {
        const name = fn.name as string;
        // a function value, as the lambda parser makes it (its own name is the binding's: recursion goes through it)
        fn.name = `anonymous<hoisted ${name} ${nextFunctionValue++}>`;
        return {
            statementKind: 'variable-declaration', name, mutable: false, optional: false, exported: false,
            declaredType: undefined, initializer: fn, loc: fn.loc,
        } as unknown as Statement;
    });
    // after the `let`s that hoisted `var`s became (a value-less declaration at the start)
    let start = 0;
    while (start < statements.length && isNode(statements[start]) && (statements[start] as Node).statementKind === 'variable-declaration' && !(statements[start] as Node).initializer)
        start++;
    const positions = bindingPositions(statements, bindings, start);
    // siblings that call each other: the one bound later needs its storage before the earlier closure captures it
    for (let i = 0; i < bindings.length; i++)
    {
        const binding = bindings[i] as unknown as Node;
        const used = referencedNames(binding.initializer, new Set());
        // a function that names itself: the inference needs its signature before the body (see variable-declaration.ts)
        if (used.has(binding.name as string))
            binding.selfReferencing = true;
        for (const later of bindings.slice(i + 1) as unknown as Node[])
            if (used.has(later.name as string))
                later.forwardReferenced = true;
    }
    // (from the end, so that a position still means what it did)
    for (let i = bindings.length - 1; i >= 0; i--)
        statements.splice(positions[i]!, 0, bindings[i]!);
}

/**
 * Where each binding goes: a closure reads what it captures when it is made, so after the last declaration of the list it
 * refers to (through its siblings too), but never after a statement that already uses it
 */
function bindingPositions(statements: unknown[], bindings: Statement[], start: number): number[]
{
    const byName = new Map(bindings.map(binding => [(binding as unknown as Node).name as string, referencedNames((binding as unknown as Node).initializer, new Set())]));
    const positions: number[] = [];
    let previous = start;
    for (const binding of bindings)
    {
        const name = (binding as unknown as Node).name as string;
        const needed = new Set<string>();
        const follow = (from: string): void =>
        {
            for (const used of byName.get(from) ?? [])
                if (!needed.has(used))
                {
                    needed.add(used);
                    follow(used);
                }
        };
        follow(name);
        let position = start;
        let used = statements.length;
        for (let i = start; i < statements.length; i++)
        {
            const statement = statements[i] as Node;
            if (used === statements.length && referencedNames(statement, new Set()).has(name))
                used = i;
            if ((statement.statementKind === 'variable-declaration' || statement.statementKind === 'class-declaration') && typeof statement.name === 'string' && needed.has(statement.name))
                position = i + 1;
        }
        // (and not before a sibling it refers to, which comes before it in `bindings`)
        positions.push(previous = Math.max(Math.min(position, used), needed.size ? Math.min(previous, used) : start));
    }
    // splicing from the end keeps the order of `bindings` only if the positions do not go down
    for (let i = positions.length - 2; i >= 0; i--)
        positions[i] = Math.min(positions[i]!, positions[i + 1]!);
    return positions;
}

/**
 * A function expression that names itself (`var f = function g() { return g; }`): only its body sees the name, so it becomes
 * `(() => { function g() { return g; } return g; })()`, whose declaration is hoisted like any other
 */
function declareOwnName(value: unknown): unknown
{
    const fn = declaredFunction(value);
    if (!fn || fn !== value || 'static' in fn || 'visibility' in fn || !referencedNames(fn.body, new Set()).has(fn.name as string))
        return value;
    const loc = fn.loc;
    const statements: unknown[] = [fn, { statementKind: 'return', value: Object.assign(new ParameterExpression(fn.name as string), { loc }), loc }];
    hoistIn(statements);
    const wrapper = {
        type: 'function-declaration', name: `anonymous<named ${fn.name as string} ${nextFunctionValue++}>`, isArrow: true, isAsync: false,
        parameters: [], returnType: undefined, exported: false, body: { statementKind: 'block', statements, loc }, loc,
    };
    return Object.assign(new CallExpression(undefined as never, wrapper as never, [], false), { loc });
}

function visit(node: unknown, topLevel: unknown[] | undefined, seen: Set<object>, javaScript: boolean): void
{
    if (!isNode(node) || seen.has(node))
        return;
    seen.add(node);
    if (Array.isArray(node))
    {
        for (const item of [...node])
            visit(item, topLevel, seen, javaScript);
        return;
    }
    for (const key of Object.keys(node))
    {
        if (notCode.has(key))
            continue;
        const value = node[key];
        // inner lists first: a nested function's own declarations are hoisted inside it
        visit(value, topLevel, seen, javaScript);
        // (where an expression is held: an initial value or the right of an assignment)
        if (javaScript && (key === 'initializer' || key === 'right'))
            node[key] = declareOwnName(value);
        if (key === 'statements' && Array.isArray(value) && value !== topLevel)
            hoistIn(value);
    }
}

/** hoists the function declarations nested in the functions and blocks of a parsed program */
export function hoistNestedFunctions(program: { statements: Statement[] }, javaScript = false): void
{
    visit(program, program.statements as unknown[], new Set(), javaScript);
}
