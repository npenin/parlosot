/**
 * Decorators: `@name` / `@name(constant, ...)` before a declaration.
 *
 * The plugin parses the list, attaches it to the declaration (`decorators`) and asks the handler registered for each name
 * to check it. It knows no decorator itself: an extension registers its handlers in `initializeParser`, with
 * `decoratorRegistry(parser).register(...)`. A name without a handler is a compile error, so a missing extension is never silent.
 */

import { asFailure, ParseContext, type Parser } from '../../../parser/parser.js';
import type { StatementParserPlugin } from '../../../shared/statement-plugin.js';
import type { Statement } from '../../../parser/statements/index.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { ASTNode, Located } from '../../../shared/extensions.js';
import { StringCursor } from '../../../parser/parser.js';
import type { SourceSpan } from '../../../parser/types.js';
import { ConstantExpression } from '../../../parser/expressions/constant-expression.js';

/** What can follow a decorator: the `statementKind` of the declaration (a function, a class, ...) */
export type DecoratedKind = 'function' | 'class' | 'enum' | 'variable' | 'interface';

export interface DecoratorNode
{
    readonly name: string;
    /** constants only (strings, numbers, booleans) */
    readonly args: readonly unknown[];
    readonly loc: SourceSpan;
}

export interface DecoratorHandler
{
    readonly name: string;
    /** the declarations the decorator may sit on */
    readonly appliesTo: readonly DecoratedKind[];
    /** returns a message when the decorator is wrong here (arguments, shape of the declaration); `undefined` when it is fine */
    check?(declaration: ASTNode, args: readonly unknown[]): string | undefined;
    /**
     * Source text to compile right after the declaration (a function, a class, ...): what the decorator generates.
     * It is parsed as a program of its own and spliced into the one being parsed; `undefined` for nothing.
     */
    expand?(declaration: ASTNode, args: readonly unknown[], fileName: string | undefined): string | undefined;
}

export class DecoratorRegistry
{
    private readonly handlers = new Map<string, DecoratorHandler>();

    register(handler: DecoratorHandler): void
    {
        this.handlers.set(handler.name, handler);
    }

    get(name: string): DecoratorHandler | undefined
    {
        return this.handlers.get(name);
    }
}

const registries = new WeakMap<object, DecoratorRegistry>();

/** The handlers of a parser (created on first use, so an extension can register before the decorator plugin is initialized) */
export function decoratorRegistry(parser: object): DecoratorRegistry
{
    let registry = registries.get(parser);
    if (!registry)
    {
        registry = new DecoratorRegistry();
        registries.set(parser, registry);
    }
    return registry;
}

/** the decorators attached to a declaration, if any */
export function decoratorsOf(node: ASTNode): readonly DecoratorNode[]
{
    return (node as { decorators?: readonly DecoratorNode[] }).decorators ?? [];
}

const kindOf: { [statementKind: string]: DecoratedKind } = {
    'function-declaration': 'function',
    'class-declaration': 'class',
    'enum-declaration': 'enum',
    'variable-declaration': 'variable',
    'interface-declaration': 'interface',
};

export class DecoratorPlugin<TType> implements StatementParserPlugin<Statement, TType>
{
    initializeParser(parser: Parser<TType>): void
    {
        decoratorRegistry(parser);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous?: Located & ExpressionLite): boolean
    {
        if (previous || context.currentMode !== 'declaration')
            return false;
        const view = source.freeze();
        view.skipWhitespaceAndComments(context.tokens);
        return view.char === '@';
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TType>)
    {
        const registry = decoratorRegistry(parser);
        const decorators: DecoratorNode[] = [];

        for (source.skipWhitespaceAndComments(context.tokens); source.char === '@'; source.skipWhitespaceAndComments(context.tokens))
        {
            const start = source.getPosition();
            source.read('@');
            const name = parser.readIdentifier(source);
            if (!name)
                return context.reportUnrecoverableError(`Expected a decorator name after '@'`, source.getPosition());

            const args: unknown[] = [];
            // (`read` moved the cursor: the `@` narrowing of `char` no longer holds)
            if ((source.char as string) === '(')
            {
                source.read('(');
                context.enterMode('expressions');
                for (source.skipWhitespaceAndComments(context.tokens); (source.char as string) !== ')'; source.skipWhitespaceAndComments(context.tokens))
                {
                    const argument = parser.parseWithPostfix<ExpressionLite>(source, context, 1);
                    if (!argument.success || !argument.output)
                        return context.reportUnrecoverableError(`Expected a constant argument for decorator '@${name}'`, source.getPosition());
                    if (!(argument.output instanceof ConstantExpression))
                        return context.reportUnrecoverableError(`Decorator '@${name}' takes constants only`, source.getPosition());
                    args.push(argument.output.value);
                    source.skipWhitespaceAndComments(context.tokens);
                    if (!source.read(','))
                        break;
                }
                context.exitMode('expressions');
                if (!source.read(')'))
                    return context.reportUnrecoverableError(`Expected ')' after the arguments of decorator '@${name}'`, source.getPosition());
            }

            if (!registry.get(name))
                return context.reportUnrecoverableError(`Unknown decorator '@${name}': no loaded extension handles it`, start);
            decorators.push({ name, args, loc: { start, end: source.getPosition() } });
        }

        const declaration = parser.parse(source, context, parser);
        if (!declaration.success || !declaration.output)
            return asFailure<Statement>(declaration);

        // `@d export function f` decorates the function, not the export
        const output = declaration.output as ASTNode & { declaration?: ASTNode };
        const exported = (output as { statementKind?: string }).statementKind === 'export-declaration' && output.declaration ? output.declaration : output;
        // (a function declared without `export` comes back as an expression statement holding the declaration)
        const held = (exported as { statementKind?: string; expression?: ASTNode });
        const target = held.statementKind === 'expression' && held.expression ? held.expression : exported;
        // (a function declaration is an expression: its tag is `type`, the statements' is `statementKind`)
        const tag = target as { statementKind?: string; type?: unknown };
        const kind = kindOf[tag.statementKind ?? (typeof tag.type === 'string' ? tag.type : '')];

        for (const decorator of decorators)
        {
            const handler = registry.get(decorator.name)!;
            if (!kind || !handler.appliesTo.includes(kind))
                return context.reportUnrecoverableError(`Decorator '@${decorator.name}' applies to ${handler.appliesTo.join(', ')} declarations only`, decorator.loc.start);
            const problem = handler.check?.(target, decorator.args);
            if (problem)
                return context.reportUnrecoverableError(problem, decorator.loc.start);
        }

        (target as { decorators?: readonly DecoratorNode[] }).decorators = decorators;

        const generated: Statement[] = [];
        for (const decorator of decorators)
        {
            const text = registry.get(decorator.name)!.expand?.(target, decorator.args, context.sourceFileName);
            if (text)
            {
                const program = parseGenerated(parser, text, `<generated by @${decorator.name}>`);
                if (typeof program === 'string')
                    return context.reportUnrecoverableError(`Decorator '@${decorator.name}' generated code that does not compile: ${program}\n${text}`, decorator.loc.start);
                generated.push(...program);
            }
        }
        if (generated.length === 0)
            return declaration as never;
        // (a block flagged as a group is spliced into the program by `parseProgram`, as `let a, b` is)
        return context.pass({
            statementKind: 'block',
            variableDeclarationGroup: true,
            statements: [declaration.output as Statement, ...generated],
            loc: (declaration.output as Located).loc,
        } as never) as never;
    }
}

/** compile generated source text into statements: they, or the message of the first error */
export function parseGenerated<TType>(parser: Parser<TType>, text: string, name: string): Statement[] | string
{
    const context = new ParseContext(name);
    const result = parser.parseProgram(new StringCursor(text, name), context);
    if (!result.success || !result.output)
        return (context.diagnostics[0]?.message ?? 'parse error');
    return [...(result.output as { statements: Statement[] }).statements];
}
