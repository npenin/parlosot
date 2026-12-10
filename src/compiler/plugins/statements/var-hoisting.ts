/**
 * `var` scoping: a `var` belongs to the whole function (or program) it is in, wherever it is written, and holds
 * `undefined` until it is assigned. After parsing, each function body gets one `let name;` per `var` name at its
 * start (an untyped `let` is `any`), and each `var name = value` becomes the assignment `name = value`
 * (a `var name;` with no value becomes nothing). Declaring the same `var` twice is then one variable, as in JavaScript.
 */
import { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';
import { renameReferences } from '../../semantic/plugins/resolve-import/_qualify-classes.js';
import type { Statement, VariableDeclaration } from '../../../parser/statements/index.js';
import type { Located } from '../../../shared/extensions.js';

type Node = Record<string, unknown>;

/** properties that hold types, positions or parse metadata, not code */
const notCode = new Set(['loc', 'overloads', 'declaredType', 'returnType', 'generic', 'types', 'implements', 'typeArgs', 'typeArguments']);

function isNode(value: unknown): value is Node
{
    return typeof value === 'object' && value !== null;
}

function isVarDeclaration(node: Node): node is Node & Located & VariableDeclaration<unknown>
{
    return node.statementKind === 'variable-declaration' && node.isVar === true && typeof node.name === 'string';
}

/** a node that starts a `var` scope of its own: something with parameters and a block body (functions, lambdas, methods, constructors) */
function isFunctionScope(node: Node): node is Node & { body: { statements: Statement[] } }
{
    return Array.isArray(node.parameters) && isNode(node.body) && node.body.statementKind === 'block' && Array.isArray(node.body.statements);
}

/**
 * `var C = class { .. }`: the class is declared under the variable's name. An anonymous one takes it, as ECMAScript names
 * it; a named one (`class Named { .. }`) keeps `Named` only inside its own body, so references to it there become `C`.
 */
export function namedClassOf(declaration: VariableDeclaration<unknown>): Statement | undefined
{
    const initializer = declaration.initializer as { type?: string; declaration?: { name?: string } } | undefined;
    const name = initializer?.declaration?.name;
    if (initializer?.type !== 'class-expression' || typeof declaration.name !== 'string' || !name)
        return undefined;
    if (!name.startsWith('$class') && name !== declaration.name)
        renameReferences(initializer.declaration, new Map([[name, declaration.name]]));
    initializer.declaration!.name = declaration.name;
    return initializer.declaration! as unknown as Statement;
}

/** what a `var` declaration becomes once its name is hoisted */
function replacement(declaration: Located & VariableDeclaration<unknown>): Statement
{
    if (!declaration.initializer)
        return { statementKind: 'block', statements: [], variableDeclarationGroup: true, loc: declaration.loc } as unknown as Statement;
    const target = Object.assign(new ParameterExpression(declaration.name as string), { loc: declaration.loc });
    const assignment = Object.assign(new BinaryExpression<ExpressionLite>(target, '=', declaration.initializer), { loc: declaration.loc });
    return { statementKind: 'expression', expression: assignment, loc: declaration.loc } as unknown as Statement;
}

/** replaces the `var` declarations under `node` (not those of nested functions) and collects their names; nested functions are hoisted on their own */
function collect(node: Node, names: Map<string, Located>, seen: Set<Node>): void
{
    if (seen.has(node))
        return;
    seen.add(node);
    for (const key of Object.keys(node))
    {
        if (notCode.has(key))
            continue;
        const value = node[key];
        if (Array.isArray(value))
        {
            for (let i = 0; i < value.length; i++)
            {
                const item: unknown = value[i];
                if (!isNode(item))
                    continue;
                const declaredClass = isVarDeclaration(item) ? namedClassOf(item) : undefined;
                if (declaredClass)
                {
                    value[i] = declaredClass;
                    visit(declaredClass as unknown as Node, names, seen);
                }
                else if (isVarDeclaration(item))
                {
                    if (!names.has(item.name as string))
                        names.set(item.name as string, item);
                    if (item.initializer && isNode(item.initializer))
                        visit(item.initializer as unknown as Node, names, seen);
                    value[i] = replacement(item);
                }
                else
                    visit(item, names, seen);
            }
        }
        else if (isNode(value))
        {
            if (isVarDeclaration(value))
            {
                if (!names.has(value.name as string))
                    names.set(value.name as string, value);
                if (value.initializer && isNode(value.initializer))
                    visit(value.initializer as unknown as Node, names, seen);
                node[key] = replacement(value);
            }
            else
                visit(value, names, seen);
        }
    }
}

function visit(node: Node, names: Map<string, Located>, seen: Set<Node>): void
{
    if (isFunctionScope(node))
        hoistInto(node.body.statements, node, seen);
    else
        collect(node, names, seen);
}

/** hoists the `var` names of `scope` (a function or the program) to the start of `statements` */
function hoistInto(statements: Statement[], scope: Node, seen: Set<Node>): void
{
    if (seen.has(scope))
        return;
    const names = new Map<string, Located>();
    // the parameters are their own scope's names already: `function f(a) { var a; }` is the parameter
    const parameters = new Set(Array.isArray(scope.parameters) ? (scope.parameters as { name?: unknown }[]).map(parameter => parameter.name).filter(name => typeof name === 'string') : []);
    collect(scope, names, seen);
    const hoisted: Statement[] = [];
    for (const [name, declaration] of names)
        if (!parameters.has(name))
            hoisted.push({
                statementKind: 'variable-declaration', name, mutable: true, optional: false, exported: false,
                declaredType: undefined, initializer: undefined, loc: declaration.loc,
            } as unknown as Statement);
    statements.unshift(...hoisted);
}

/** hoists the `var` declarations of a parsed program, function by function */
export function hoistVarDeclarations(program: { statements: Statement[] }): void
{
    hoistInto(program.statements, program as unknown as Node, new Set());
}
