/**
 * `toString` with a base, on a value held as `any`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-number-radix.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('toString(radix) on an any', () =>
{
    it('writes a number in a base from 2 to 36', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(id(255).toString(2), id(255).toString(), id(255).toString(undefined), id(0.5).toString(2), id(-255).toString(16));
    for (const base of [1, 37]) { try { id(5).toString(base); console.log("none"); } catch (e) { console.log(e instanceof RangeError); } }`), [
            '11111111 255 255 0.1 -ff',
            'true',
            'true',
        ]));

    it('hands the argument to the method an object brings', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(id({ toString(a) { return "own" + a; } }).toString(1));`), [
            'own1',
        ]));
});
