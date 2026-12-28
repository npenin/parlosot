import { colonToken } from '../../helpers/punctuation.js';
import type { ParseContext, Parser, StringCursor } from '../../parser.js';

/** Moves past the label of a tuple element (`name:` in `[name: string]`), which says nothing about the type; past nothing when there is none. */
export function skipTupleLabel<TNative>(source: StringCursor, context: ParseContext, parser: Parser<TNative>): void
{
    if (context.currentMode !== 'type')
        return;
    const view = source.freeze();
    if (!parser.readIdentifier(view))
        return;
    view.skipWhitespaceAndComments(context.tokens);
    if (!colonToken.parse(view))
        return;
    view.skipWhitespaceAndComments(context.tokens);
    source.offset = view.offset;
}
