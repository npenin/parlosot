/**
 * `for..of` over a `Map` or a `Set` of plain JavaScript, which does not say what it holds: the elements are any value.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/untyped-collection-loop.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('for..of over a collection of JavaScript', () =>
{
    it('takes its elements in any operation', () => assert.strictEqual(runProgram(`
const map = new Map([['k', 1], ['l', 2]]), set = new Set([5, 6]);
let t = '', n = 0;
for (const [k, v] of map.entries()) t += k + v;
for (const [k, v] of map) t += k + v;
for (const e of map) t += e[0] + e.length;
for (const v of map.values()) n += v * 2;
for (const v of set) n += v + v;
console.log(t, n);
`, {}, 'main.js').trimEnd(), 'k1l2k1l2k2l2 28'));
});
