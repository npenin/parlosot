/**
 * The variable of a `for..of` that a closure captures, in a program that can replace the iterator: one storage for both walks.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-loop-captured.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const replace = 'Array.prototype[Symbol.iterator] = function* () { yield 7; };';

describe('a captured variable of a loop whose iterator may be replaced', () =>
{
    it('is the same on both walks in JavaScript', () => assert.strictEqual(runProgram(`
const run = xs => { let t = ''; for (const x of xs) { const f = () => x; t += f() + ';'; } return t; };
const gen = function* (xs) { for (const x of xs) { const f = () => x; yield f(); } };
const all = xs => { let t = ''; const it = gen(xs); for (let s = it.next(); !s.done; s = it.next()) t += s.value + ';'; return t; };
const pairs = m => { let t = ''; for (const [k, v] of m) { const f = () => k + v; t += f() + ';'; } return t; };
const m = new Map([['k', 1]]);
let top = '';
for (const x of ['a']) { const f = () => x; top += f(); }
console.log(run([1, 2]), all([1, 2]), pairs(m), top);
${replace}
for (const x of ['a']) { const f = () => x; top += f(); }
console.log(run([1, 2]), all([1, 2]), top);
`, {}, 'main.js').trimEnd(), '1;2; 1;2; k1; a\n7; 7; a7'));
    it('is the same on both walks in typed code', () => assert.strictEqual(runProgram(`
function run(xs: number[]): number { let t = 0; for (const x of xs) { const f = (): number => x; t += f(); } return t; }
function sum(xs: Set<number>): number { let t = 0; for (const x of xs) { const f = (): number => x; t += f(); } return t; }
function first(xs: number[]): number { const [a] = xs; const f = (): number => a; return f(); }
export function main(): i32
{
    const s = new Set<number>([4, 5]);
    console.log(run([1, 2]), sum(s), first([3]));
    ${replace.replace('Array.prototype', '(Array.prototype as any)').replace('function* ()', 'function* (): any')}
    console.log(run([1, 2]), sum(s), first([3]));
    return 0 as i32;
}
`, {}, 'main.ts').trimEnd(), '3 9 3\n7 9 7'));
});
