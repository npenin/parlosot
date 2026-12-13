import { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import { sequenceOf } from '../../../parser/helpers/sequence.js';
import { nextInModule } from '../../../pipeline/module-counters.js';
/**
 * Enhanced For Statement Plugin
 * Parses:
 *   - Traditional: for (init; condition; increment) { ... }
 *   - For-in: for (const key in object) { ... }
 *   - For-of: for (const item of array) { ... }
 */


import { ConstantExpression } from '../../../parser/expressions/constant-expression.js';
import { CallExpression } from '../../../parser/expressions/call-expression.js';
import { asExpression, asStatement, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from '../../../pipeline/types.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { Token } from '../../../parser/helpers/token.js';
import type { ForStatement, TraditionalForStatement, ForInStatement, ForOfStatement, Statement, VariableDeclaration } from '../../../parser/statements/index.js';
import type { Located } from '../../../shared/extensions.js';
import type { SourcePosition } from '../../../parser/types.js';
import { augmentResults } from '../../../pipeline/runner.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';

import { expandDestructuring } from '../../../parser/helpers/destructuring.js';
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';

const forToken = new Token('for');
const openParen = new Token('(');
const closeParen = new Token(')');
const forInstructionSplit = new Token(';');
const inToken = new Token('in');
const ofToken = new Token('of');
const constToken = new Token('const');
const letToken = new Token('let');
const varToken = new Token('var');

export class ForStatementPlugin<TNative> implements ParserWalkerPlugin<Located & ForStatement, TNative>
{

    can_walk(node: ExpressionLite | Statement): node is Located & ForStatement
    {
        return 'statementKind' in node && node.statementKind === 'for';
    }

    walk(statement: ForStatement, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult<any>
    {
        switch (statement.loopType)
        {
            case 'for-of':
                augmentResults(context, composer.walk(statement.iterable, context, composer));
                break;
            case 'for-in':
                augmentResults(context, composer.walk(statement.object, context, composer));
                break;
            case 'traditional':
            default:
                if (statement.initializer)
                    augmentResults(context, composer.walk(statement.initializer, context, composer));
                if (statement.condition)
                    augmentResults(context, composer.walk(statement.condition, context, composer));
                if (statement.increment)
                    augmentResults(context, composer.walk(statement.increment, context, composer));
                break;
        }
        return augmentResults(context, composer.walk(statement.body, context, composer));
    }

    initializeParser(parser: Parser<TNative>): void
    {
        forToken.registerKeyword(parser);
        openParen.registerKeyword(parser);
        closeParen.registerKeyword(parser);
        forInstructionSplit.registerKeyword(parser);
        // inToken.registerKeyword(parser);
        // ofToken.registerKeyword(parser);
        // constToken.registerKeyword(parser);
        // letToken.registerKeyword(parser);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== 'statements') return false;
        return forToken.can_parse(source, /\s|\(/);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>)
    {
        source.skipWhitespaceAndComments(context.tokens);

        const start = source.getPosition();
        if (!forToken.parse(source))
        {
            return context.reportRecoverableError(`Expected 'for'`, source.getPosition());
        }
        context.tokens.push({ start: start.offset, end: source.offset, type: 'keyword' })


        source.skipWhitespaceAndComments(context.tokens);

        if (!openParen.parse(source))
        {
            return context.reportRecoverableError(`Expected '(' after 'for'`, source.getPosition());
        }

        source.skipWhitespaceAndComments(context.tokens);

        // Look ahead to determine loop type
        const checkpoint = source.offset;
        const isForInOrOf = this.isForInOrOfPattern(source, context, parser);
        source.offset = checkpoint; // Reset

        if (isForInOrOf)
        {
            return context.pass(this.parseForInOrOf(source, context, parser, start, isForInOrOf));
        }
        // `for (k in o)`, `for ([a, b] of xs)`, `for (o.p of xs)`: an existing target is assigned on each turn
        const target = this.assignmentTarget(source, context, parser);
        if (target)
            return context.pass(this.parseForTargetInOrOf(source, context, parser, start, target));
        else
        {
            return context.pass(this.parseTraditionalFor(source, context, parser, start));
        }
    }

    /** the target of `for (target in/of ...)` that is not a declaration, read up to `in` / `of` (a left-hand side, not the `in` operator) */
    private assignmentTarget(source: StringCursor, context: ParseContext, parser: Parser<TNative>): (Located & ExpressionLite) | undefined
    {
        if (constToken.can_parse(source) || letToken.can_parse(source) || varToken.can_parse(source))
            return undefined;
        const view = source.freeze();
        const inner = context.clone();
        inner.enterMode('expressions');
        const parsed = parser.parseWithPostfix(view, inner, 99);
        if (!parsed.success || !parsed.output)
            return undefined;
        view.skipWhitespaceAndComments(inner.tokens);
        if (!inToken.can_parse(view, /[\s(\[{'"]/) && !ofToken.can_parse(view, /[\s(\[{'"]/))
            return undefined;
        return parsed.output as Located & ExpressionLite;
    }

    private parseForTargetInOrOf(source: StringCursor, context: ParseContext, parser: Parser<TNative>, start: SourcePosition, target: Located & ExpressionLite): PipelineRunResult<ForOfStatement>
    {
        // (read again on the real cursor: the look-ahead used a copy)
        context.enterMode('expressions');
        const parsed = parser.parseWithPostfix(source, context, 99);
        if (!context.exitMode('expressions').success)
            return context;
        if (!parsed.success || !parsed.output)
            return parsed as never;
        target = parsed.output as Located & ExpressionLite;
        source.skipWhitespaceAndComments(context.tokens);
        const isForIn = inToken.parse(source);
        if (!isForIn)
            ofToken.parse(source);
        source.skipWhitespaceAndComments(context.tokens);
        const expression = parser.parseExpression(source, context);
        if (!expression.success || !expression.output)
            return context.reportRecoverableError(`Expected expression after '${isForIn ? 'in' : 'of'}' in for loop`, source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        if (!closeParen.parse(source))
            return context.reportRecoverableError(`Expected ')'`, source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        const body = asStatement(parser.parseStatement(source, context, 1), context);
        if (!body.success || !body.output)
            return context.reportRecoverableError(`Expected statement after 'for in/of'`, source.getPosition());
        const loc = expression.output.loc!;
        const iterable = isForIn
            ? Object.assign(new CallExpression(
                Object.assign(new ParameterExpression('Object'), { loc }) as never,
                Object.assign(new ConstantExpression('keys'), { loc }) as never,
                [expression.output] as never, false), { loc })
            : expression.output;
        // `for (const $f of xs) { target = $f; body }`
        const temporary = `$f${nextInModule("for-of")}`;
        const value = Object.assign(new ParameterExpression(temporary), { loc: target.loc });
        const isPattern = (target as { type?: string; newType?: string }).type === 'new' && ((target as { newType?: string }).newType === '[' || (target as { newType?: string }).newType === '{');
        const assignments: Statement[] = isPattern
            ? expandDestructuring({ statementKind: 'variable-declaration', name: target, mutable: true, optional: false, exported: false, declaredType: undefined, initializer: value, loc: target.loc } as unknown as Located & VariableDeclaration<TNative>, true) as unknown as Statement[]
            : [{ statementKind: 'expression', expression: Object.assign(new BinaryExpression<ExpressionLite>(target, '=', value), { loc: target.loc }), loc: target.loc } as unknown as Statement];
        const loopBody = body.output as Located & Statement;
        return context.pass({
            statementKind: 'for',
            loopType: 'for-of',
            variable: temporary,
            mutable: false,
            iterable,
            body: { statementKind: 'block', statements: [...assignments, ...(loopBody.statementKind === 'block' ? (loopBody as unknown as { statements: Statement[] }).statements : [loopBody])], loc: loopBody.loc } as unknown as Located & Statement,
            loc: { start, end: source.getPosition() }
        } as unknown as ForOfStatement);
    }

    private isForInOrOfPattern(source: StringCursor, context: ParseContext, parser: Parser<TNative>): false | VariableDeclaration<TNative>
    {
        // Check if starts with 'const' or 'let'
        if (!constToken.can_parse(source) && !letToken.can_parse(source) && !varToken.can_parse(source))
        {
            return false;
        }

        source.skipWhitespaceAndComments(context.tokens);

        const varMatch = parser.parse(source, context, parser);
        // Get variable name using exec
        if (!varMatch?.success) return false;

        if (!varMatch.output || !('statementKind' in varMatch.output) || varMatch.output.statementKind !== 'variable-declaration')
            return false;

        source.skipWhitespaceAndComments(context.tokens);

        // Check for 'in' or 'of'
        return inToken.can_parse(source) || ofToken.can_parse(source) ? varMatch.output as VariableDeclaration<TNative> : false;
    }

    private parseForInOrOf(source: StringCursor, context: ParseContext, parser: Parser<TNative>, start: SourcePosition, varDecl: VariableDeclaration<TNative>): PipelineRunResult<(ForInStatement | ForOfStatement)>
    {
        source.skipWhitespaceAndComments(context.tokens);

        // const varMatch = parser.parseStatement(source, context);
        // augmentResults(context, varMatch);
        // if (!varMatch.success)
        //     return context;

        // const varDecl = varMatch.output as VariableDeclaration<TNative>;
        if (varDecl.declaredType || varDecl.initializer)
            return context.reportUnrecoverableError('Unexpected a variable type declaration or variable initialization', source.getPosition());

        source.offset = varDecl.loc!.end.offset;

        const varName = varDecl.name;

        // varName = varMatch[0];
        source.skipWhitespaceAndComments(context.tokens);

        // Check for 'in' or 'of'
        const isForIn = inToken.parse(source);
        const isForOf = !isForIn && ofToken.parse(source);

        if (!isForIn && !isForOf)
        {
            return context.reportRecoverableError(`Expected 'in' or 'of' in for loop`, source.getPosition());
        }

        source.skipWhitespaceAndComments(context.tokens);

        // Parse the iterable/object expression
        const expression = parser.parseExpression(source, context);
        if (!expression.success || !expression.output)
        {
            return context.reportRecoverableError(`Expected expression after '${isForIn ? 'in' : 'of'}' in for loop`, source.getPosition());
        }

        source.skipWhitespaceAndComments(context.tokens);

        if (!closeParen.parse(source))
        {
            return context.reportRecoverableError(`Expected ')'`, source.getPosition());
        }

        source.skipWhitespaceAndComments(context.tokens);

        // Parse body
        const body = asStatement(parser.parseStatement(source, context, 1), context);
        if (!body.success || !body.output)
            return context.reportRecoverableError(`Expected statement after 'for in/of'`, source.getPosition());

        // `for (k in o)` walks the own keys of `o`: `for (k of Object.keys(o))`
        const loc = expression.output.loc!;
        const iterable = isForIn
            ? Object.assign(new CallExpression(
                Object.assign(new ParameterExpression('Object'), { loc }) as never,
                Object.assign(new ConstantExpression('keys'), { loc }) as never,
                [expression.output] as never, false), { loc })
            : expression.output;
        {
            let loopVariable: typeof varName | string = varName;
            let loopBody: Located & Statement = body.output as Located & Statement;
            if (typeof varName !== 'string' || varDecl.isVar)
            {
                // `for (const [k, v] of xs) body` -> `for (const $f of xs) { const [k, v] = $f; body }`;
                // `for (var x of xs) body` -> `for (const $f of xs) { var x = $f; body }`: the `var` is then hoisted
                const temporary = `$f${nextInModule("for-of")}`;
                const declarations = expandDestructuring({
                    statementKind: 'variable-declaration',
                    name: varName,
                    mutable: varDecl.mutable,
                    optional: false,
                    exported: false,
                    ...(varDecl.isVar ? { isVar: true } : {}),
                    declaredType: undefined,
                    initializer: Object.assign(new ParameterExpression(temporary), { loc: varDecl.loc }),
                    loc: varDecl.loc,
                } as unknown as Located & VariableDeclaration<TNative>);
                loopVariable = temporary;
                loopBody = { statementKind: 'block', statements: [...declarations, ...(loopBody.statementKind === 'block' ? (loopBody as unknown as { statements: Statement[] }).statements : [loopBody])], loc: loopBody.loc } as unknown as Located & Statement;
            }
            return context.pass({
                statementKind: 'for',
                loopType: 'for-of',
                variable: loopVariable,
                mutable: varDecl.mutable,
                iterable,
                body: loopBody,
                loc: { start, end: source.getPosition() }
            });
        }
    }

    private parseTraditionalFor(source: StringCursor, context: ParseContext, parser: Parser<TNative>, start: SourcePosition): PipelineRunResult<Located & TraditionalForStatement>
    {
        source.skipWhitespaceAndComments(context.tokens);

        // Parse initializer
        let initializer: Statement | undefined;
        if (!forInstructionSplit.can_parse(source))
        {
            const initializerResult = asStatement(parser.parseStatement(source, context, 1), context);
            if (!initializerResult.success || !initializerResult.output)
                return context.reportRecoverableError(`Expected initializer statement in for loop`, source.getPosition());
            initializer = initializerResult.output;
        }
        else if (!forInstructionSplit.parse(source))
            return context.reportRecoverableError(`Expected ';' after for initializer`, source.getPosition());

        source.skipWhitespaceAndComments(context.tokens);

        // Parse condition
        let condition: Located & ExpressionLite | undefined;
        if (!forInstructionSplit.can_parse(source))
        {
            const conditionResult = asExpression(parser.parseExpression(source, context), context);
            if (!conditionResult.success || !conditionResult.output)
                return context.reportRecoverableError(`Expected condition expression in for loop`, source.getPosition());
            condition = conditionResult.output;
            source.skipWhitespaceAndComments(context.tokens);
            if (!forInstructionSplit.parse(source))
                return context.reportRecoverableError(`Expected ';' after for condition`, source.getPosition());
        }
        else if (!forInstructionSplit.parse(source))
            return context.reportRecoverableError(`Expected ';' after for condition`, source.getPosition());

        source.skipWhitespaceAndComments(context.tokens);

        // Parse increment
        let increment: Located & ExpressionLite | undefined;
        if (!closeParen.can_parse(source))
        {
            const incrementResult = asExpression(parser.parseExpression(source, context), context);
            if (!incrementResult.success || !incrementResult.output)
                return context.reportRecoverableError(`Expected increment expression in for loop`, source.getPosition());
            increment = incrementResult.output;
            source.skipWhitespaceAndComments(context.tokens);
            // `i++, j--`: the comma operator
            if (source.char === ',')
            {
                const sequence: (Located & ExpressionLite)[] = [increment];
                while (source.read(','))
                {
                    source.skipWhitespaceAndComments(context.tokens);
                    const next = asExpression(parser.parseExpression(source, context), context);
                    if (!next.success || !next.output)
                        return context.reportRecoverableError(`Expected increment expression in for loop`, source.getPosition());
                    sequence.push(next.output);
                    source.skipWhitespaceAndComments(context.tokens);
                }
                increment = sequenceOf(sequence);
            }
            if (!closeParen.parse(source))
            {
                return context.reportRecoverableError(`Expected ')' but found '${source.char}'`, source.getPosition());
            }
        }
        else if (!closeParen.parse(source))
            return context.reportRecoverableError(`Expected ')' after for increment`, source.getPosition());

        source.skipWhitespaceAndComments(context.tokens);

        // Parse body
        const body = asStatement(parser.parseStatement(source, context, 1), context);
        if (!body.success || !body.output)
            return context.reportRecoverableError(`Expected statement after 'for'`, source.getPosition());

        return context.pass({
            statementKind: 'for',
            loopType: 'traditional',
            initializer,
            condition,
            increment,
            body: body.output,
            loc: { start, end: source.getPosition() }
        });
    }
}
