/**
 * `for..of` over a value only known at run time: arrays, strings, `Map`, `Set`, typed arrays and objects with a `[Symbol.iterator]()`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/for-of-any.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('for..of over an any', () =>
{
    it('walks an array as it is at each step, a string by code points', () =>
        assert.deepStrictEqual(runJavaScript(`
    const xs = []; xs.push(1); xs.push("b"); for (const x of xs) console.log(typeof x, x);
    let steps = 0; for (const x of xs) { if (steps++ < 3) xs.push(steps); } console.log(steps, xs.length);
    let text = ""; for (const c of id("a\\u{1F600}b")) text += c + "|"; console.log(text);
    for (const x of id([])) console.log("never", x); for (const x of id("")) console.log("never", x);`), [
            'number 1',
            'string b',
            '5 5',
            'a|\u{1F600}|b|',
        ]));

    it('walks a Map, a Set and a typed array', () =>
        assert.deepStrictEqual(runJavaScript(`
    for (const entry of id(new Map([["a", 1], ["b", 2]]))) console.log(entry[0], entry[1]);
    let sum = 0; for (const v of id(new Set([1, 2, 3]))) sum += v; console.log(sum);
    let bytes = 0; const view = new Uint8Array(2); view[0] = 250; view[1] = 5; for (const b of id(view)) bytes += b; console.log(bytes);`), [
            'a 1',
            'b 2',
            '6',
            '255',
        ]));

    it('follows the iterator an object gives, with break, continue and nested loops', () =>
        assert.deepStrictEqual(runJavaScript(`
    const o = { [Symbol.iterator]() { let i = 0; return { next() { i++; return { done: i > 4, value: i * 10 }; } }; } };
    for (const v of id(o)) { if (v === 20) continue; if (v === 40) break; console.log(v); }
    let pairs = ""; for (const a of id([0, 1])) for (const b of id([a, "x"])) pairs += a + "" + b + " "; console.log(pairs);
    const wrapped = { [Symbol.iterator]() { return id([7, 8]); } }; for (const v of id(wrapped)) console.log(v);`), [
            '10',
            '30',
            '00 0x 11 1x ',
            '7',
            '8',
        ]));

    it('throws a TypeError for anything else', () =>
        assert.deepStrictEqual(runJavaScript(`
    const values = [5, true, undefined, null, { a: 1 }, function () { }, { [Symbol.iterator]: 3 }, { [Symbol.iterator]() { return 1; } }, { [Symbol.iterator]() { return { next() { return 1; } }; } }];
    let refused = 0; for (let i = 0; i < values.length; i++) { try { for (const x of id(values[i])) { console.log("walked", i); break; } } catch (e) { if (e instanceof TypeError) refused++; else console.log(i, e.message); } }
    console.log(refused);`), [
            '9',
        ]));

    it('works in .tsn, in a function that returns from the loop, and over a class and a generator', () =>
    {
        const out = runProgram(`
function id(x: any): any { return x; }
function find(values: any, wanted: any): number
{
    let i = 0;
    for (const value of values)
    {
        if (value === wanted)
            return i;
        i++;
    }
    return -1;
}
class Range { constructor(public n: number) { } [Symbol.iterator]() { let i = 0; const n = this.n; return { next: () => ({ done: i >= n, value: i++ }) }; } }
function* count(n: number): Generator<number> { yield n; yield n + 1; }
export function main(): i32
{
    console.log(find([1, "b", 3], "b"), find("abc", "c"), find(new Set<number>([4]), 5));
    const numbers: number[] = [1, 2]; let total = 0;
    for (const n of id(numbers)) total += n as number;
    console.log(total);
    for (const x of id(new Range(2))) console.log("range", x);
    for (const x of id(count(5))) console.log("generator", x);
    return 0 as i32;
}
`);
        assert.deepStrictEqual(out.trim().split('\n'), ['1 2 -1', '3', 'range 0', 'range 1', 'generator 5', 'generator 6']);
    });

    it('gives a loop variable that is an any itself', () =>
        assert.deepStrictEqual(runJavaScript(`
    let small = 0; for (const x of id([1, 5, 2])) if (x < 3) small += x * 2; console.log(small);
    for (const o of id([{ a: 1 }])) console.log(o.a + 1, o.missing);`), [
            '6',
            '2 undefined',
        ]));
});
