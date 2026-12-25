import type { ExpressionLite } from '../../expressions/expression.js';
import type { ParserPlugin } from '../../../shared/parser-plugin.js';
import type { Located } from '../../../shared/extensions.js';
import type { ParseContext, StringCursor } from '../../parser.js';
import { numberType, type LiteralType } from '../../../compiler/semantic/plugins/type-inference/_types.js';

const literal = /-?\s*(?:0[bB][01_]+|0[oO][0-7_]+|0[xX][\da-fA-F_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)/;

/** A number written as a type: `1 | -1`. */
export class NumberLiteralTypePlugin implements ParserPlugin<Located & LiteralType<any>>
{
    private readonly mode: string;

    constructor(mode: 'type' | 'type-definition')
    {
        this.mode = mode;
    }

    can_parse(source: StringCursor, context: ParseContext, parser: unknown, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== this.mode || previous)
            return false;
        const position = source.offset;
        source.skipWhitespaceAndComments(context.tokens);
        const matches = /^-?\s*\.?\d/.test(source.string.slice(source.offset, source.offset + 16));
        source.offset = position;
        return matches;
    }

    parse(source: StringCursor, context: ParseContext)
    {
        source.skipWhitespaceAndComments(context.tokens);
        const start = source.getPosition();
        const text = source.exec(literal)![0].replaceAll('_', '');
        context.tokens.push({ start: start.offset, end: source.offset, type: 'number' });
        const negative = text.startsWith('-');
        const value = Number((negative ? text.slice(1) : text).trim());
        return context.pass({ kind: 'literal', parent: numberType, value: negative ? -value : value, loc: { start, end: source.getPosition() } } as Located & LiteralType<any>);
    }
}
