import { Token } from '../helpers/token.js';
import { canReadDelimitedToken, ParseContext, readWhitespaceDelimitedToken, StringCursor, type Parser } from '../parser.js';

export interface RestDelimiters
{
    start: Token;
    ends: Token[];
}

export function canParseDelimitedEnd(source: StringCursor, end: Token | undefined): boolean
{
    if (!end)
        return false;
    if (!/\s/.test(end.value))
        return end.can_parse(source);

    return readWhitespaceDelimitedToken(source.freeze(), end.value, []);
}

export function parseDelimitedEnd(source: StringCursor, end: Token, tokenTypes: ParseContext['tokens']): boolean
{
    if (!/\s/.test(end.value))
        return !!end.parse(source);

    return readWhitespaceDelimitedToken(source, end.value, tokenTypes);
}

export function delimitedOperatorDelimiters(operator: string, partCount: number): RestDelimiters | undefined
{
    const parts = operator.split(',');
    if (parts.some(part => part.length === 0))
        return undefined;

    if (parts.length !== partCount + 1 && parts.length !== partCount)
        return undefined;

    return {
        start: new Token(parts[0]!),
        ends: parts.slice(1).map(part => new Token(part))
    };
}

export function hasDelimitedEndAhead(
    source: StringCursor,
    operator: string,
    partCount: number,
    restParameters: readonly boolean[] = [],
    parser: Parser<any>,
    after?: RegExp,
): boolean
{
    const delimiters = delimitedOperatorDelimiters(operator, partCount);
    if (!delimiters)
        return false;

    const view = source.freeze();
    view.offset += delimiters.start.value.length;
    const offset = view.offset;
    for (const [index, end] of delimiters.ends.entries())
    {
        const found = parser.fastForwardToClosingPair(view, end.value);
        if (!found || (!restParameters[index] && view.offset == offset))
            return false;
        canReadDelimitedToken(view, end.value);
    }
    // (what follows the last delimiter, when the operator says what it must be)
    if (after && !(view as StringCursor).exec(after))
        return false;
    return true;
}

/** Infer the delimiters encoded by an operator with trailing rest parameters. */
export function restDelimiters(operator: string, restCount: number): RestDelimiters | undefined
{
    if (restCount < 1 || operator.length < restCount + 1)
        return undefined;

    const start = new Token(operator[0]!);
    const remainder = operator.slice(1);

    if (restCount === 1)
        return { start, ends: [new Token(remainder.startsWith(',') ? remainder.slice(1) : remainder)] };

    const nextStart = remainder.search(/[([{]/);
    if (nextStart < 1 || nextStart === remainder.length - 1)
        return undefined;

    return {
        start,
        ends: [new Token(remainder.slice(0, nextStart + 1)), new Token(remainder.slice(nextStart + 1))]
    };
}
