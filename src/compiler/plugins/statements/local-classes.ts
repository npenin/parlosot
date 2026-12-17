/**
 * Classes declared inside a function: `function f() { class C { .. } return new C(); }`.
 *
 * The backend knows classes by name for the whole program, so a class declared in a function is moved to the module's
 * top level, under a name of its own (`C$<file><n>`), and the function's references to it are renamed. That keeps
 * its meaning when the class uses nothing of the function: no parameter, variable or local function (another class
 * of the function that moves too is fine). One difference remains: ECMAScript makes a new class each time the
 * declaration runs, here every call shares one.
 *
 * A class that uses the function's own names stays where it is, marked `capturing`: each evaluation of its
 * declaration makes a new class there, whose methods are closures (llvm/plugins/statements/captured-class.ts).
 */
import path from 'node:path';
import type { Statement } from '../../../parser/statements/index.js';
import { renameReferences } from '../../semantic/plugins/resolve-import/_qualify-classes.js';

type Node = Record<string, unknown>;

const notCode = new Set(['loc', 'overloads', 'declaredType', 'returnType', 'generic', 'types', 'implements', 'typeArgs', 'typeArguments']);

function isNode(value: unknown): value is Node
{
    return typeof value === 'object' && value !== null;
}

/** functions, lambdas, methods and constructors: something with parameters and a block body */
function isFunctionScope(node: Node): node is Node & { parameters: unknown[]; body: { statements: Statement[] } }
{
    return Array.isArray(node.parameters) && isNode(node.body) && node.body.statementKind === 'block' && Array.isArray(node.body.statements);
}

function isClassDeclaration(node: unknown): node is Node & { statementKind: 'class-declaration'; name: string }
{
    return isNode(node) && node.statementKind === 'class-declaration' && typeof node.name === 'string';
}

/** calls `visit` on each child node of `node` that is code */
function eachChild(node: Node, visit: (child: Node) => void): void
{
    for (const key of Object.keys(node))
    {
        if (notCode.has(key))
            continue;
        const value = node[key];
        if (Array.isArray(value))
        {
            for (const item of value)
                if (isNode(item))
                    visit(item);
        }
        else if (isNode(value))
            visit(value);
    }
}

/** the names a function scope declares itself: its parameters and what its body declares, not what nested functions declare */
function declaredNames(scope: Node & { parameters: unknown[] }): Set<string>
{
    const names = new Set<string>();
    for (const parameter of scope.parameters)
        if (isNode(parameter) && typeof parameter.name === 'string')
            names.add(parameter.name);
    const visit = (node: Node, top: boolean): void =>
    {
        if (!top && isFunctionScope(node))
        {
            // a nested function's own name is a name of this scope; its insides are not
            if (node.type === 'function-declaration' && typeof node.name === 'string' && !node.name.startsWith('anonymous<'))
                names.add(node.name);
            return;
        }
        if ((node.statementKind === 'variable-declaration' || node.statementKind === 'class-declaration') && typeof node.name === 'string')
            names.add(node.name);
        if (node.statementKind === 'class-declaration' && !top)
            return;
        eachChild(node, child => visit(child, false));
    };
    visit(scope, true);
    return names;
}

/** the names a class reads (references and callees), less those its own methods declare */
function freeNames(declaration: Node): Set<string>
{
    const used = new Set<string>();
    const declared = new Set<string>();
    const seen = new Set<Node>();
    const visit = (node: Node): void =>
    {
        if (seen.has(node))
            return;
        seen.add(node);
        if (node.type === 'param' && typeof node.name === 'string')
            used.add(node.name);
        if (node.type === 'call' && node.source == null && isNode(node.method) && node.method.type === 'const' && typeof node.method.value === 'string')
            used.add(node.method.value);
        if (isFunctionScope(node))
            for (const name of declaredNames(node))
                declared.add(name);
        eachChild(node, visit);
    };
    visit(declaration);
    // `extends B`: the base is a name the class reads too
    const base = (declaration.extends as { name?: unknown } | undefined)?.name;
    if (typeof base === 'string')
        used.add(base);
    for (const name of declared)
        used.delete(name);
    used.delete(declaration.name as string);
    used.delete('this');
    return used;
}

/** the statement lists of a function body (blocks, branches, loops), not those of nested functions or classes */
function statementLists(scope: Node, lists: Statement[][]): void
{
    const visit = (node: Node, top: boolean): void =>
    {
        if (!top && (isFunctionScope(node) || isClassDeclaration(node)))
            return;
        if (Array.isArray(node.statements))
            lists.push(node.statements as Statement[]);
        eachChild(node, child => visit(child, false));
    };
    visit(scope, true);
}

let nextLocalClass = 0;

/** the declaration of the base of a class that captures, when it is a local class too: those are not found among the module's statements */
export const localBaseClasses = new WeakMap<object, Node>();

/** lifts the local classes of `program` that use nothing of their function (see above); returns those left in place */
export function liftLocalClasses(program: { statements: Statement[] }, modulePath: string): Node[]
{
    const slug = path.basename(modulePath).replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_]/g, '_');
    const captured: Node[] = [];
    const seen = new Set<Node>();
    /** the local classes, by the name they are renamed to */
    const renamed = new Map<string, Node>();

    /** `outer`: the names of the enclosing function scopes; `lifted` collects the classes to declare at module level */
    const visit = (node: Node, outer: Set<string>[], lifted: Node[]): void =>
    {
        if (seen.has(node))
            return;
        seen.add(node);
        if (!isFunctionScope(node))
        {
            eachChild(node, child => visit(child, outer, lifted));
            return;
        }
        const own = declaredNames(node);
        const scopes = [...outer, own];
        // the insides first: a class in a method of a local class is handled within that method
        eachChild(node, child => visit(child, scopes, lifted));

        const lists: Statement[][] = [];
        statementLists(node, lists);
        const local: { list: Statement[]; declaration: Node & { name: string } }[] = [];
        for (const list of lists)
            for (const statement of list)
                if (isClassDeclaration(statement))
                    local.push({ list, declaration: statement });
        if (!local.length)
            return;

        // a class that uses another local class that moves is fine: settle which ones move together
        const locals = new Set<string>();
        for (const names of scopes)
            for (const name of names)
                locals.add(name);
        const moving = new Set(local.map(entry => entry.declaration.name));
        const uses = new Map(local.map(entry => [entry.declaration.name, freeNames(entry.declaration)] as const));
        let changed = true;
        while (changed)
        {
            changed = false;
            for (const name of [...moving])
                for (const used of uses.get(name)!)
                    if (locals.has(used) && !moving.has(used))
                    {
                        moving.delete(name);
                        changed = true;
                        break;
                    }
        }

        const renames = new Map<string, string>();
        for (const entry of local)
        {
            const name = `${entry.declaration.name}$${slug}${nextLocalClass++}`;
            renames.set(entry.declaration.name, name);
            renamed.set(name, entry.declaration);
            if (!moving.has(entry.declaration.name))
            {
                (entry.declaration as { capturing?: boolean }).capturing = true;
                captured.push(entry.declaration);
                continue;
            }
            entry.list.splice(entry.list.indexOf(entry.declaration as unknown as Statement), 1);
            lifted.push(entry.declaration);
        }
        if (renames.size)
        {
            renameReferences(node, renames);
            for (const entry of local)
                if (renames.has(entry.declaration.name))
                    renameReferences(entry.declaration, renames);
        }
    };

    // the local classes found under a top-level statement are declared just before it
    for (let i = 0; i < program.statements.length; i++)
    {
        const lifted: Node[] = [];
        visit(program.statements[i] as unknown as Node, [], lifted);
        if (lifted.length)
        {
            program.statements.splice(i, 0, ...(lifted as unknown as Statement[]));
            i += lifted.length;
        }
    }
    for (const declaration of captured)
    {
        const base = (declaration.extends as { name?: unknown } | undefined)?.name;
        const found = typeof base === 'string' ? renamed.get(base) : undefined;
        if (found)
            localBaseClasses.set(declaration, found);
    }
    return captured;
}
