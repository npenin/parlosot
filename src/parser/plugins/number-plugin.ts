
import type { ParserPlugin } from "../../shared/parser-plugin.js";

import { ConstantExpression } from "../expressions/constant-expression.js";
import { CallExpression } from "../expressions/call-expression.js";
import { ParameterExpression } from "../expressions/parameter-expression.js";
import type { ExpressionLite } from "../expressions/expression.js";
import type { ParseContext, Parser, StringCursor } from "../parser.js";
import type { Located } from "../../shared/extensions.js";

export class Int32Plugin implements ParserPlugin<Located & ConstantExpression<number>>
{
    can_parse(source: StringCursor, context: ParseContext, parser: Parser, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== 'expressions') return false;
        const position = source.offset;
        source.skipWhitespaceAndComments(context.tokens);
        // `.5` is a number where no expression comes before it
        const matches = '0123456789'.includes(source.char ?? 'x') || !previous && source.char === '.' && '0123456789'.includes(source.string[source.offset + 1] ?? 'x');
        source.offset = position;
        return matches;
    }
    parse(source: StringCursor, context: ParseContext, parser: Parser, previous?: Located & (ExpressionLite))
    {
        const start = source.getPosition();
        // decimal (`1`, `1.5`, `1.`, `.5`, `1e3`), binary, octal, hexadecimal, and the legacy octal of sloppy code (`010` is 8; `08` is decimal)
        const numStr = source.exec(/0[bB]([01_]+)|0[oO]([0-7_]+)|0[xX]([0-9a-fA-F_]+)|(0[0-7]+)(?![\d.eE])|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?/)!;

        // `12n`, `0xffn`: a BigInt is made by the runtime from the literal's text (`BigInt.literal("12")`)
        if (source.char === 'n' && /^(?:0[xXoObB][\da-fA-F_]+|0|[1-9][\d_]*)$/.test(numStr[0]))
        {
            source.offset++;
            context.tokens.push({ start: start.offset, end: source.offset, type: 'number' });
            const span = { start, end: source.getPosition() };
            const at = <T extends object>(node: T): T => Object.assign(node, { loc: span });
            return context.pass(at(new CallExpression(at(new ParameterExpression('BigInt')) as never, at(new ConstantExpression('literal')) as never, [at(new ConstantExpression(numStr[0]))] as never, false)) as never);
        }

        context.tokens.push({ start: start.offset, end: source.offset, type: 'number' });
        const loc = { start, end: source.getPosition() };
        let radix = 10;
        let value: number;
        if (numStr[1] !== undefined)
        {
            radix = 2;
            value = Number.parseInt(numStr[1].replaceAll('_', ''), 2);
        }
        else if (numStr[2] !== undefined || numStr[4] !== undefined)
        {
            radix = 8;
            value = Number.parseInt((numStr[2] ?? numStr[4]!).replaceAll('_', ''), 8);
        }
        else if (numStr[3] !== undefined)
        {
            radix = 16;
            value = Number.parseInt(numStr[3].replaceAll('_', ''), 16);
        }
        else
            value = Number(numStr[0].replaceAll('_', ''));
        return context.pass(Object.assign(new ConstantExpression(value), { loc, radix }));
    }
}