/**
 * The look-ahead for a closing bracket (`Parser.fastForwardToClosingPair`) and operator symbols that hold a '/':
 * that '/' is not the start of a regex literal. The operators are declared here, the parser core knows none of them.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ParseContext, Parser, StringCursor } from '../parser/parser.js';
import { BaseExtension, LogicExtension, MathExtension, TypeScriptExtension } from '../extensions/index.js';
import { ExtensionLoader } from '../core/extension-loader/extension-loader.js';
import { numberType, type Operator } from '../compiler/semantic/plugins/type-inference/_types.js';

function infix(operator: string): Operator<string>
{
    return {
        kind: 'function', operator, type: 'infix', tokenType: 'operator',
        precedence: 70, associativity: 'left', parsingModes: ['expressions'],
        parameters: [{ name: 'left', type: numberType }, { name: 'right', type: numberType }],
        returnType: numberType,
    } as Operator<string>;
}

function createParser(...operators: string[]): Parser<string>
{
    const loader = new ExtensionLoader<string>();
    for (const extension of [BaseExtension, MathExtension, LogicExtension, TypeScriptExtension])
        loader.registerExtension(extension as never);
    const parser = new Parser<string>({ loader });
    loader.registerPlugin(parser);
    parser.options.operators!.registerAll(operators.map(infix));
    parser.initialize();
    return parser;
}

/** what stands between the cursor, just after a '(', and the ')' the look-ahead finds */
function upToClosing(parser: Parser<string>, text: string): string | undefined
{
    const cursor = new StringCursor(text);
    return parser.fastForwardToClosingPair(cursor, ')') ? text.slice(0, cursor.offset) : undefined;
}

describe('looking for a closing bracket past an operator symbol with a slash', () =>
{
    const parser = createParser('~/', '~/~/');

    for (const [title, inside, after] of [
        ['a comment with a slash follows', '17 ~/ 5', '; // the `~/` operator'],
        ['no spaces', 'a~/b', ' + (c / d);'],
        ['used twice', 'a ~/ (b) ~/ c', ';'],
        ['after a string', '"17" ~/ 5', '; // a/b'],
        ['a symbol with two slashes', 'a ~/~/ b', '; // a/b'],
        ['a comment right after the symbol', 'a ~//* ) */ b', ';'],
        ['a regex literal as the right operand', 'a ~/ /x)/', ';'],
        ['a division', 'a / b', '; // a/b'],
        ['a regex literal after `=`', 'a = /x)/', ';'],
        ['a regex literal after `!`', '!/x)/.test(s)', ';'],
        ['a regex literal after a prefix `~`', '~/x)/', ';'],
        ['a regex literal after an infix and a prefix', 'a + ~/x)/', ';'],
    ] as const)
        it(title, () => assert.equal(upToClosing(parser, `${inside})${after}`), inside));

    it('a closing `>` is not inside the `>>` operator', () =>
    {
        // (the cursor stands after the inner type arguments, between the two `>`)
        const text = 'Map<string, Box<T>>();';
        const cursor = new StringCursor(text);
        cursor.offset = text.indexOf('>') + 1;
        assert.ok(parser.fastForwardToClosingPair(cursor, '>'));
        assert.equal(cursor.offset, text.indexOf('>') + 1);
    });

    it('depends on what is registered', () =>
    {
        // without `~/`, the same text is `~` before the regex literal `/ 5); // the `~/`
        assert.equal(upToClosing(createParser(), '17 ~/ 5); // the `~/` operator'), undefined);
    });

    it('parses the call', () =>
    {
        // (the plugins are shared by all parsers and read the operators of the last one made)
        const parser = createParser('~/');
        const text = 'print(17 ~/ 5); // the `~/` operator';
        const cursor = new StringCursor(text);
        const result = parser.parseExpression(cursor, new ParseContext('memory:operator-symbol-slash'));
        assert.ok(result.success, JSON.stringify(result.diagnostics));
        assert.equal(cursor.offset, text.indexOf(';'));
    });
});
