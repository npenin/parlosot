/**
 * A method read off a value held as `any`, which its prototype holds once the program has written that.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/instance-method-values.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('a built-in method read off a value', () =>
{
    it('is the one of the prototype', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map()), s = id(new Set()), w = id(new WeakMap()), r = id(/a/), a = id([1]), t = id("a");
    console.log(m.get === Map.prototype.get, s.add === Set.prototype.add, w.delete === WeakMap.prototype.delete, r.exec === RegExp.prototype.exec, a.push === Array.prototype.push, t.trim === String.prototype.trim);`), [
            'true true true true true true',
        ]));

    it('runs on another receiver, or refuses it', () =>
        assert.deepStrictEqual(runJavaScript(`
    const w = id(new WeakMap()); WeakMap.prototype; const other = id(new WeakMap()); const k = {}; w.set.call(other, k, 3); console.log(other.get(k), w.has(k));
    for (const bad of [false, 1, null, undefined, {}, id(new Map())]) { try { w.delete.call(bad, {}); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            '3 false',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
        ]));
});
