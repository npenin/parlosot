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
    const results = (replacement: string): string => runProgram(`
const map = new Map([['k', 1]]), set = new Set([5]);
const attempt = f => { try { return f(); } catch (e) { return e instanceof TypeError ? e.message : 'another error'; } };
const own = () => ({ i: 0, next() { return this.i++ < 2 ? { done: false, value: 'n' + this.i } : { done: true, value: undefined }; }, [Symbol.iterator]() { return this; } });
Map.prototype.keys = ${replacement};
Set.prototype.values = ${replacement};
console.log(attempt(() => { let t = ''; for (const k of map.keys()) t += k + ';'; for (const v of set.values()) t += v + ';'; return t; }));
console.log(attempt(() => { const it = map.keys(); return typeof it; }));
`, {}, 'main.js').trimEnd();
    // (JavaScript gives `object` on the second line: ROADMAP.md, "an iterator object for collections")
    it('are those of the function that replaced the method, in for..of', () =>
    {
        assert.strictEqual(results("function () { return ['a', 'b']; }"), "a;b;a;b;\nThe method 'keys' the program put in a built-in prototype returned an array, this call needs an object");
        assert.strictEqual(results('own'), "n1;n2;n1;n2;\nThe method 'keys' the program put in a built-in prototype returned an object, this call needs an object");
    });
});
