/**
 * `keys()`, `values()` and `entries()` of a `Map` or a `Set` in plain JavaScript that can reach a built-in prototype: what they give is still walked.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-js-collection-iterators.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('the iterators of a collection in JavaScript that reaches a prototype', () =>
{
    it('are walked by for..of', () => assert.strictEqual(runProgram(`
const map = new Map([['k', 1]]), set = new Set([5]);
let t = '';
for (const k of map.keys()) t += k;
for (const v of map.values()) t += v;
for (const [k, v] of map.entries()) t += k + v;
for (const v of set.values()) t += v;
console.log(t);
if (t === 'none') Array.prototype.x = 1;
`, {}, 'main.js').trimEnd(), 'k1k15'));
});
