/**
 * Architecture: with no extension loaded, the parser accepts nothing (every language feature comes from a plugin).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Compiler, ExtensionLoader, Parser } from 'compiler';

/** one snippet for each kind of thing a language could let through by accident */
const snippets = [
    'a', 'a;', '1', '1.5', '"text"', "'text'", '`text`', '/re/', 'true', 'null',
    '1 + 2', 'a = 1', 'f()', 'a.b', 'a[0]', '(a)', '[1]', '{}', ';', '+', '(',
    'let a = 1;', 'const a = 1;', 'if (a) b;', 'while (a) b;', 'for (;;) {}', 'return;',
    'function f() {}', 'class A {}', 'interface I {}', 'type T = a;', 'import a from "b";', 'export const a = 1;',
];

function parse(source: string)
{
    const loader = new ExtensionLoader<unknown>();
    const compiler = new Compiler<unknown, unknown>({ loader, phases: ['parse'] });
    loader.registerPlugin(new Parser(compiler.options));
    return compiler.compile(source);
}

describe('parser without extensions', () =>
{
    for (const source of snippets)
        it(`rejects ${JSON.stringify(source)}`, () =>
        {
            const result = parse(source);
            assert.equal(result.success, false);
            assert.match(result.diagnostics.map(diagnostic => diagnostic.message).join('\n'), /No plugin handled/);
        });
});
