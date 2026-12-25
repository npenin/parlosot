/**
 * The methods of a string held as `any`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-string-methods.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('a string held as any', () =>
{
    it('reads a character from either end', () =>
        assert.deepStrictEqual(runJavaScript(`
    const s = id("abc"); console.log(s.at(0), s.at(-1), s.at(9), s.charCodeAt(1), s.charCodeAt(9), s.codePointAt(2), s.codePointAt(9));`), [
            'a c undefined 98 NaN 99 undefined',
        ]));

    it('searches from a position', () =>
        assert.deepStrictEqual(runJavaScript(`
    const s = id("abcabc"); console.log(s.indexOf("a", 1), s.indexOf("a", -5), s.indexOf("a", 9), s.indexOf("", 9), s.lastIndexOf("a"), s.lastIndexOf("a", 2), s.lastIndexOf("z"));
    console.log(s.includes("a", 4), s.includes("a", 3), s.startsWith("b", 1), s.startsWith("a", 1), s.endsWith("b", 2), s.endsWith("c"), s.endsWith("c", undefined));`), [
            '3 0 -1 6 3 0 -1',
            'false true true false true true true',
        ]));

    it('pads, repeats and splits', () =>
        assert.deepStrictEqual(runJavaScript(`
    const s = id("ab"); console.log(s.padStart(5) + "|", s.padEnd(5, "xy"), s.padStart(1), s.padEnd(4, ""), s.repeat(2), s.repeat(0) === "");
    for (const n of [-1, Infinity]) { try { s.repeat(n); console.log("none"); } catch (e) { console.log(e instanceof RangeError); } }
    console.log(id("a,b,c").split(",", 2).join("|"), id("a,b").split(",", 0).length, id("a,b").split(undefined, 3).length, id("a,b,c").split(",", -1).length);`), [
            '   ab| abxyx ab ab abab true',
            'true',
            'true',
            'a|b 0 1 3',
        ]));
});
