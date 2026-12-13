/**
 * Function declarations inside a function or a block: `function f() {}` there is a closure value bound to `f` for the
 * whole of its statement list, as in JavaScript (where the declaration is hoisted to the start of its scope). After
 * parsing, each such declaration becomes `const f = <the function as a value>` at the start of its statement list,
 * after the `let` declarations of the hoisted `var`s (so it can capture them). The top-level functions of a module
 * are left alone: the inference already hoists their signatures.
 *
 * A function that calls a sibling declared further down is put after it (it captures the sibling's binding);
 * siblings that call each other keep the order they were written in.
 */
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
function referencedNames(node: unknown, names: Set<string>, seen = new Set<object>()): Set<string>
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
    let at = 0;
    while (at < statements.length && isNode(statements[at]) && (statements[at] as Node).statementKind === 'variable-declaration' && !(statements[at] as Node).initializer)
        at++;
    statements.splice(at, 0, ...bindings);
}

function visit(node: unknown, topLevel: unknown[] | undefined, seen: Set<object>): void
{
    if (!isNode(node) || seen.has(node))
        return;
    seen.add(node);
    if (Array.isArray(node))
    {
        for (const item of [...node])
            visit(item, topLevel, seen);
        return;
    }
    for (const key of Object.keys(node))
    {
        if (notCode.has(key))
            continue;
        const value = node[key];
        // inner lists first: a nested function's own declarations are hoisted inside it
        visit(value, topLevel, seen);
        if (key === 'statements' && Array.isArray(value) && value !== topLevel)
            hoistIn(value);
    }
}

/** hoists the function declarations nested in the functions and blocks of a parsed program */
export function hoistNestedFunctions(program: { statements: Statement[] }): void
{
    visit(program, program.statements as unknown[], new Set());
}
