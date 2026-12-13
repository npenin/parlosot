import type { DelimitedOperator, ParamDescriptor } from '../../compiler/semantic/plugins/type-inference/_types.js';

import type { Located } from '../../shared/extensions.js';
import type { MatchingOperator, OperatorRegistry } from '../../shared/operator-registry.js';
import { CachedParserPlugin, type PostfixPlugin } from '../../shared/parser-plugin.js';
import type { ExpressionLite } from '../expressions/expression.js';
import { commaToken } from '../helpers/punctuation.js';
import { ParseContext, type Parser, type StringCursor } from '../parser.js';
import { canParseDelimitedEnd, delimitedOperatorDelimiters, hasDelimitedEndAhead, parseDelimitedEnd } from './rest-parameters.js';
import { escapeRegex } from '../helpers/_uncategorized.js';
import { SpreadExpression } from '../expressions/index.js';
import type { TokenType } from '../../shared/token-type.js';

export class DelimitedPlugin<TNative = string> extends CachedParserPlugin<MatchingOperator<TNative, DelimitedOperator<TNative, ExpressionLite>>[], Located & ExpressionLite, TNative>
    implements PostfixPlugin<Located & ExpressionLite, TNative>
{
    readonly isPostfix = true;

    private operators?: OperatorRegistry<TNative>;

    initializeParser(parser: Parser<TNative>): void
    {
        this.operators = parser.options.operators!;
    }

    can_parse(
        source: StringCursor,
        context: ParseContext,
        parser: Parser<TNative>,
        previous?: Located & ExpressionLite,
        minPrecedence: number = 0,
    ): boolean
    {
        if (!previous)
            return false;

        const view = source.freeze();
        view.skipWhitespaceAndComments(context.tokens);
        // `u8[33]` in a type: a length, read by the array type suffix
        if (context.currentMode === 'type' && view.freeze().exec(/\[\s*\d+\s*\]/))
            return false;
        const matches = this.operators?.can_parse<DelimitedOperator<TNative, ExpressionLite>>(view, context.currentMode);

        if (!matches?.length)
            return false;

        const eligible = matches?.map(group => ({
            ...group,
            operators: group.operators.filter(operator =>
                operator.type === 'delimited'
                && operator.precedence > minPrecedence
                && (!operator.appliesTo || operator.appliesTo(previous))
                && hasDelimitedEndAhead(
                    view,
                    operator.operator,
                    operator.parameters.length - 1,
                    operator.parameters.slice(1).map(parameter => parameter.rest === true),
                    parser,
                    operator.after,
                )
            )
        })).filter(group => group.operators.length > 0);

        this.addToCache(
            context.sourceFileName,
            source.offset,
            context.currentMode,
            eligible);
        return (eligible.length ?? 0) > 0;
    }

    parse(
        source: StringCursor,
        context: ParseContext,
        parser: Parser<TNative>,
        previous?: Located & ExpressionLite,
    )
    {
        if (!previous)
            return context.reportUnrecoverableError('Delimited operator requires a left operand', source.getPosition());
        const cachedOperators = this.getMatches!(context.sourceFileName, source.offset, context.currentMode);
        if (!cachedOperators)
            return context.reportUnrecoverableError('Cannot proceed without a cached delimited operator match', source.getPosition());

        source.skipWhitespaceAndComments(context.tokens);
        const start = source.getPosition();
        let tokenStart = start;

        let matchingOperator: MatchingOperator<TNative, DelimitedOperator<TNative, ExpressionLite>> | undefined;
        for (const candidate of cachedOperators ?? [])
        {
            if (candidate.token.parse(source, candidate.follow))
            {
                matchingOperator = candidate;
                break;
            }
        }
        if (!matchingOperator)
            return context.reportUnrecoverableError('Could not parse delimited operator', source.getPosition());

        // (several left after their ends were looked for: the one with the most delimiters says the most, `f<T>(x)` before `f<T>`)
        let operator = matchingOperator.operators.length === 1 ? matchingOperator.operators[0] : undefined;
        if (!operator)
            for (const candidate of matchingOperator.operators)
                if (!operator || candidate.parameters.length > operator.parameters.length)
                    operator = candidate;
        if (!operator?.parse)
            return context.reportUnrecoverableError(`Delimited operators ${matchingOperator.operators.map(o => o.operator).join(', ')} require a combine implementation`, source.getPosition());

        const parameters: ParamDescriptor<any>[] = (operator.parameters as ParamDescriptor<any>[]).slice(1);
        const delimiters = delimitedOperatorDelimiters(operator.operator, parameters.length);
        if (!delimiters)
            return context.reportUnrecoverableError(`Invalid delimited operator '${operator.operator}'`, source.getPosition());

        const parts: (ExpressionLite | ExpressionLite[])[] = [];
        const tokenTypes = operator.tokenType as (keyof typeof TokenType)[];

        for (let partIndex = 0; partIndex < parameters.length; partIndex++)
        {
            const parameter = parameters[partIndex]!;
            const values: ExpressionLite[] = [];
            const end = delimiters.ends[partIndex]!;
            const tokenEnd = source.offset;

            source.skipWhitespaceAndComments(context.tokens);
            if (!canParseDelimitedEnd(source, end))
            {
                if (tokenTypes)
                    context.tokens.push({ start: tokenStart.offset, end: tokenEnd, type: tokenTypes[partIndex]! })

                const first = this.parsePart(source, context, parser, parameter);
                if (!first.success || !first.output)
                    return context.reportUnrecoverableError(`Expected expression in delimited operator`, source.getPosition());
                values.push(first.output as ExpressionLite);

                source.skipWhitespaceAndComments(context.tokens);
                while (parameter.rest && commaToken.parse(source))
                {
                    source.skipWhitespaceAndComments(context.tokens);

                    if (canParseDelimitedEnd(source, end))
                        break;

                    const value = this.parsePart(source, context, parser, parameter);
                    if (!value.success || !value.output)
                        return context.reportUnrecoverableError(`Expected expression after ','`, source.getPosition());
                    values.push(value.output as ExpressionLite);
                    source.skipWhitespaceAndComments(context.tokens);
                }
            }

            if (!end && parameter.rest)
                return context.reportUnrecoverableError('Invalid operator definition');

            tokenStart = source.getPosition();
            if (end && !parseDelimitedEnd(source, end, context.tokens))
                return context.reportUnrecoverableError(`Expected delimiter '${end.value}'`, source.getPosition());
            parts.push(parameter.rest ? values : values[0]!);
        }

        // (no call spread in the natively compiled dialect yet: delimited operators have at most four parts)
        const parse = operator.parse! as (...args: any[]) => any;
        const result = parts.length === 0 ? parse(context, previous)
            : parts.length === 1 ? parse(context, previous, parts[0])
                : parts.length === 2 ? parse(context, previous, parts[0], parts[1])
                    : parts.length === 3 ? parse(context, previous, parts[0], parts[1], parts[2])
                        : parts.length === 4 ? parse(context, previous, parts[0], parts[1], parts[2], parts[3])
                            : undefined;
        if (!result)
            return context.reportUnrecoverableError(`Delimited operator '${operator.operator}' has too many parts`, source.getPosition());
        if (!result.loc)
            result.loc = { start, end: source.getPosition() };
        // an operator that ends where its last part ends has no end without parts (`f()`): it ends here
        else if (!result.loc.end)
            result.loc.end = source.getPosition();
        return context.pass(result);
    }

    private parsePart(
        source: StringCursor,
        context: ParseContext,
        parser: Parser<TNative>,
        parameter: ParamDescriptor<TNative>,
    )
    {
        if (parameter.parsingMode)
            context.enterMode(parameter.parsingMode);

        try
        {
            const start = source.getPosition();
            const spread = parameter.rest && source.read('...');

            const result = parser.parseWithPostfix<ExpressionLite>(source, context, 1);

            if (!spread || !result.success)
                return result;

            return context.pass(new SpreadExpression(result.output!));
        }
        finally
        {
            if (parameter.parsingMode)
                context.exitMode(parameter.parsingMode);
        }
    }
}
