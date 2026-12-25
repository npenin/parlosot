/**
 * A `RegExp` held as `any`: its methods, and the array `exec` gives.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-regexp.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('a RegExp held as any', () =>
{
    it('has its properties and methods', () =>
        assert.deepStrictEqual(runJavaScript(`
    const r = id(/a(b)?/g); console.log(r.source, r.flags, r.global, r.sticky, r.ignoreCase, r.multiline, r.lastIndex);
    console.log(r.test("xab"), r.lastIndex, r.test("xab"), r.lastIndex, r.toString(), String(r), \`\${r}\`, r + ""); r.lastIndex = 2; console.log(r.exec("ab ab")[0], r.lastIndex);`), [
            'a(b)? g true false false false 0',
            'true 3 false 0 /a(b)?/g /a(b)?/g /a(b)?/g /a(b)?/g',
            'ab 5',
        ]));

    it('exec gives the groups, the index and the input, or null', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(/a(b)?(c)?/).exec("xab"); console.log(m.index, m.input, m.length, m[0], m[1], m[2], m.groups, Array.isArray(m), "groups" in m);
    console.log(id(/z/).exec("a"), id(/undefined/).exec()[0], id(/1/).exec(213).index, id(/l/).exec({ toString() { return "null"; } }).index);`), [
            '1 xab 3 ab b undefined undefined true true',
            'null undefined 1 2',
        ]));
});
