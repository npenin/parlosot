/**
 * Expression statement plugin.
 * Handles standalone expressions as statements (e.g., function calls).
 */


import { asExpression, asFailure, ParseContext, Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from '../../../pipeline/types.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { ExpressionStatement, Statement } from '../../../parser/statements/index.js';
import type { Located } from '../../../shared/extensions.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import { expandDestructuring } from '../../../parser/helpers/destructuring.js';

export class ExpressionStatementPlugin implements ParserWalkerPlugin<Located & ExpressionStatement>
{

    can_walk(node: ExpressionLite | Statement): node is Located & ExpressionStatement
    {
        return 'statementKind' in node && node.statementKind === 'expression';
    }

    walk(statement: ExpressionStatement, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult<any>
    {
        return composer.walk(statement.expression, context, composer);
    }
    can_parse(source: StringCursor, context: ParseContext, parser: Parser, previous?: ExpressionLite, minPrecedence?: number): boolean
    {
        if (context.currentMode !== 'statements' || !parser) return false;

        // const identifier = parser.canParseNonKeyword(source);
        // if (identifier && parser.reservedKeywords.has(identifier))
        // {
        //     return false;
        // }

        // `type Name = ...` / `type Name<T> = ...` is a type alias, not the identifier `type` followed by something
        if (/^\s*type\s+[A-Za-z_$][A-Za-z0-9_$]*\s*[<=]/.test(source.string.slice(source.offset, source.offset + 256)))
            return false;

        // a statement that starts with `class` is a class declaration, never a class expression (ECMAScript 14.5)
        if (/^\s*class(?![\w$])/.test(source.string.slice(source.offset, source.offset + 64)))
            return false;

        // Check if this could be an expression statement
        // Don't match on reserved keywords
        return parser.canHandle(source, context, 'expressions', previous, minPrecedence);
    }

    /** `[a, b] = v;` / `({ a } = o);`: a destructuring assignment as a statement becomes the assignments of its targets */
    private static destructured(statement: Located & ExpressionStatement): (Located & Statement)[]
    {
        const expression = statement.expression as { type?: string; operator?: string; left?: { type?: string; newType?: string }; right?: unknown };
        if (expression.type !== 'binary' || expression.operator !== '=' || expression.left?.type !== 'new' || expression.left.newType !== '[' && expression.left.newType !== '{')
            return [statement];
        return expandDestructuring({ statementKind: 'variable-declaration', name: expression.left, mutable: true, optional: false, exported: false, declaredType: undefined, initializer: expression.right, loc: statement.loc } as never, true) as unknown as (Located & Statement)[];
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser, previous?: Located & ExpressionLite)
    {
        source.skipWhitespaceAndComments(context.tokens);

        // Parse an expression (not a statement)
        // `function f() {}` starting a statement is a declaration: it ends at its `}` (`function f() {}\n[1].map(..)` is two statements)
        const isDeclaration = /^(?:async\s+)?function(?:\s*\*\s*|\s+)[\p{ID_Start}$_]/u.test(source.string.slice(source.offset, source.offset + 128));
        if (isDeclaration)
            context.enterMode('expressions');
        const expression = isDeclaration
            ? asExpression(parser.parse<Located & ExpressionLite>(source, context, parser) as never, context)
            : asExpression(parser.parseExpression(source, context), context);
        if (isDeclaration && !context.exitMode('expressions').success)
            return context;
        if (!expression.success || !expression.output)
            return asFailure(expression);

        // `a, b;`: the comma operator as a statement is each expression in turn (a group the enclosing block flattens)
        const view = source.freeze();
        view.skipWhitespaceAndComments(context.tokens);
        if (view.char === ',')
        {
            const statements: (Located & ExpressionStatement)[] = [{ statementKind: 'expression', expression: expression.output, loc: expression.output.loc }];
            while (true)
            {
                source.skipWhitespaceAndComments(context.tokens);
                if (!source.read(','))
                    break;
                source.skipWhitespaceAndComments(context.tokens);
                const next = asExpression(parser.parseExpression(source, context), context);
                if (!next.success || !next.output)
                    return asFailure(next);
                statements.push({ statementKind: 'expression', expression: next.output, loc: next.output.loc });
            }
            parser.tryReadEndOfStatement(source);
            source.skipWhitespaceAndComments(context.tokens);
            return context.pass({ statementKind: 'block', statements: statements.flatMap(statement => ExpressionStatementPlugin.destructured(statement)), variableDeclarationGroup: true, loc: { start: expression.output.loc.start, end: source.getPosition() } } as unknown as Located & ExpressionStatement);
        }

        parser.tryReadEndOfStatement(source);
        // return context;

        source.skipWhitespaceAndComments(context.tokens);

        const statement: Located & ExpressionStatement = {
            statementKind: 'expression',
            expression: expression.output,
            loc: { start: expression.output.loc.start, end: source.getPosition() }
        };

        const assignments = ExpressionStatementPlugin.destructured(statement);
        if (assignments.length !== 1 || assignments[0] !== statement)
            return context.pass({ statementKind: 'block', statements: assignments, variableDeclarationGroup: true, loc: statement.loc } as unknown as Located & ExpressionStatement);
        return context.pass(statement);
    }
}
