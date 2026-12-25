/**
 * `yield` and `await` in the body of a `for..of` over a value only known at run time: it is walked as in a plain loop (for-of-any.test.ts).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/for-of-any-yield.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const run = (code: string): string[] => runProgram(code).trim().split('\n').filter(line => !line.startsWith('not using cached'));

describe('yield in a for..of over an any', () =>
{
    // (each generator stops after a few steps: a loop that never ends fails instead of hanging)
    it('walks collections, arrays, strings, typed arrays and iterators', () =>
        assert.deepStrictEqual(run(`
function id(x: any): any { return x; }
class Range { constructor(public n: number) { } [Symbol.iterator]() { let i = 0; const n = this.n; return { next: () => ({ done: i >= n, value: i++ }) }; } }
function* each(values: any): Generator<any> { let steps = 0; for (const v of values) { yield v; steps += 1; if (steps > 5) return; } }
function show(name: string, values: any): void { let text = name; for (const v of each(values)) text += " " + v; console.log(text); }
export function main(): i32
{
    show("set", new Set<number>([5, 6]));
    show("map", new Map<string, number>([["a", 1], ["b", 2]]));
    show("array", [1, "x", true]);
    show("string", "a\\u{1F600}b");
    const view = new Uint8Array(2 as u32); view[0] = 250 as u8; view[1] = 5 as u8; show("typed", view);
    show("object", new Range(3));
    show("generator", each([7, 8]));
    show("empty", []);
    try { show("number", 5); } catch (e) { console.log(e instanceof TypeError, (e as Error).message); }
    return 0 as i32;
}
`), ['set 5 6', 'map a,1 b,2', 'array 1 x true', 'string a \u{1F600} b', 'typed 250 5', 'object 0 1 2', 'generator 7 8', 'empty', 'true number is not iterable']));

    it('keeps two walks apart, with continue, break and an array that grows', () =>
        assert.deepStrictEqual(run(`
function* pairs(left: any, right: any): Generator<any>
{
    for (const a of left)
    {
        if (a === 2) continue;
        for (const b of right) { if (b === "z") break; yield a + "" + b; }
    }
}
function* growing(xs: any): Generator<any> { for (const x of xs) { if (x < 3) xs.push(x + 1); yield x; } }
export function main(): i32
{
    let text = ""; for (const p of pairs(new Set<number>([1, 2, 3]), ["x", "y", "z", "w"])) text += p + " "; console.log(text.trim());
    const first: any = pairs([1, 3], "ab"), second: any = pairs([1, 3], "ab");
    first.next(); console.log(first.next().value, second.next().value);
    let grown = ""; for (const x of growing([1])) grown += x; console.log(grown);
    return 0 as i32;
}
`), ['1x 1y 3x 3y', '1b 1a', '123']));

    it('is walked the same with an await', () =>
        assert.deepStrictEqual(run(`
async function total(values: any): Promise<number>
{
    let sum = 0, steps = 0;
    for (const v of values) { sum += await Promise.resolve(v as number); steps += 1; if (steps > 5) return -1; }
    return sum;
}
async function go(): Promise<void> { console.log(await total(new Set<number>([4, 5])), await total([1, 2])); }
export function main(): i32 { go(); return 0 as i32; }
`), ['9 3']));
});
