/**
 * Class expressions: `const C = class { .. }`, `new (class extends Base { .. })()`, `f(class {})`.
 *
 * The class is parsed as a declaration (an anonymous one gets a name of its own) and stands in the expression as a
 * `class-expression` node. After parsing, `liftClassExpressions` declares each such class just before the statement
 * that holds it and leaves the class's name in its place, so the rest of the compiler only sees class declarations.
 */
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { ParseContext, Parser, StringCursor } from '../../../parser/parser.js';
import { Token } from '../../../parser/helpers/token.js';
import type { ClassDeclaration, Statement, VariableDeclaration } from '../../../parser/statements/index.js';
import { namedClassOf } from './var-hoisting.js';
import type { PipelineRunResult } from '../../../pipeline/types.js';
import type { Located } from '../../../shared/extensions.js';
import { ClassDeclarationPlugin } from './class-declaration.js';

const classToken = new Token('class');

export interface ClassExpression<TNative> extends ExpressionLite
{
    readonly type: 'class-expression';
    readonly declaration: Located & ClassDeclaration<TNative>;
}

export class ClassExpressionPlugin<TNative>
{
    private readonly declarations = new ClassDeclarationPlugin<TNative>();

    can_parse(source: StringCursor, context: ParseContext): boolean
    {
        return context.currentMode === 'expressions' && classToken.can_parse(source, /[\s{]/);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>): PipelineRunResult<Located & ClassExpression<TNative>>
    {
        const start = source.getPosition();
        const declaration = this.declarations.parse(source, context, parser) as PipelineRunResult<Located & ClassDeclaration<TNative>>;
        if (!declaration.success || !declaration.output)
            return declaration as never;
        return context.pass({ type: 'class-expression', declaration: declaration.output, loc: { start, end: source.getPosition() } } as Located & ClassExpression<TNative>);
    }
}

type Node = Record<string, unknown>;

const notCode = new Set(['loc', 'overloads', 'declaredType', 'returnType', 'generic', 'types', 'implements', 'typeArgs', 'typeArguments']);

function isNode(value: unknown): value is Node
{
    return typeof value === 'object' && value !== null;
}

function isStatementList(value: unknown): value is Statement[]
{
    return Array.isArray(value) && value.some(item => isNode(item) && typeof item.statementKind === 'string');
}

/** replaces the class expressions under `node` by their names, collecting their declarations; statement lists inside are lifted on their own */
function replaceIn(node: Node, lifted: Statement[], seen: Set<Node>): void
{
    if (seen.has(node))
        return;
    seen.add(node);
    for (const key of Object.keys(node))
    {
        if (notCode.has(key))
            continue;
        const value = node[key];
        if (key === 'statements' && isStatementList(value))
            liftIn(value, seen);
        else if (Array.isArray(value))
        {
            for (let i = 0; i < value.length; i++)
                if (isNode(value[i]))
                    value[i] = replaceOne(value[i] as Node, lifted, seen);
        }
        else if (isNode(value))
            node[key] = replaceOne(value, lifted, seen);
    }
}

function replaceOne(node: Node, lifted: Statement[], seen: Set<Node>): Node
{
    if (node.type !== 'class-expression')
    {
        replaceIn(node, lifted, seen);
        return node;
    }
    const declaration = node.declaration as Node & Located & ClassDeclaration<unknown>;
    // a class expression inside this class (a field initializer, a method's default value) is lifted before it
    replaceIn(declaration, lifted, seen);
    lifted.push(declaration);
    return Object.assign(new ParameterExpression(declaration.name), { loc: node.loc }) as unknown as Node;
}

/** in a statement list, each statement's class expressions are declared just before it */
function liftIn(statements: Statement[], seen: Set<Node>): void
{
    for (let i = 0; i < statements.length; i++)
    {
        const lifted: Statement[] = [];
        // `const C = class { .. }`: the anonymous class takes the name and is the declaration itself
        const named = (statements[i] as { statementKind?: string }).statementKind === 'variable-declaration'
            ? namedClassOf(statements[i] as unknown as VariableDeclaration<unknown>) : undefined;
        if (named)
            statements[i] = named;
        const statement = statements[i] as unknown as Node;
        replaceIn(statement, lifted, seen);
        if (lifted.length)
        {
            statements.splice(i, 0, ...lifted);
            i += lifted.length;
        }
    }
}

export function liftClassExpressions(program: { statements: Statement[] }): void
{
    liftIn(program.statements, new Set());
}
