/**
 * A function with a `...rest` parameter called through the type of a function that has none: it receives its arguments in an array,
 * whether the call is in the program or in the runtime (`[1].map(f)`).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/rest-callback.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const lines = (output: string) => output.trim().split('\n');

/** `body` as a function of a plain JavaScript module */
const javascript = (body: string) => lines(runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `export function run() {\n${body}\n}\n` }));

const program = (declarations: string, body: string) => lines(runProgram(`
${declarations}
export function main(): i32
{
${body}
    return 0 as i32;
}
`));

describe('a rest function passed to a method of a typed array', () =>
{
    it('takes a variadic built-in', () =>
        assert.deepStrictEqual(javascript(`
    function run(q) { console.log([1, 5].map(q)[0]); }
    run(Math.max);
    const lowest = Math.min;
    console.log([4, 5].map(lowest)[1]);
    console.log([1, 5].map(Math.max)[0]);`), ['1', '1', '1']));

    it('gives the function its arguments', () =>
        assert.deepStrictEqual(javascript(`
    const first = (...a) => a[0];
    console.log([5, 6].map(first)[1]);
    console.log(["x", "y"].map(first)[1]);
    const second = (...a) => a[1];
    console.log(["x", "y"].map(second)[1]);
    const above = (...a) => a[0] > 1;
    console.log([1, 2, 3].filter(above).length);
    const down = (...a) => a[1] - a[0];
    console.log([1, 3, 2].sort(down)[0]);
    function last(...a) { return a[a.length - 1]; }
    console.log(["x", "y"].map(last)[1]);`), ['6', 'y', '1', '2', '3', '1']));

    it('types the rest parameter of a function written in the call as an array', () =>
        assert.deepStrictEqual(javascript(`
    console.log([5, 6].map((...a) => a[0])[1]);
    console.log([1, 2, 3].reduce((...a) => a[0] + a[1], 0));
    console.log([1, 2, 3].filter((...a) => a[0] > 1).length);
    console.log([5, 6].map((x, ...a) => x + a[0])[1]);
    new Map([["k", 2]]).forEach((...a) => console.log(a[0], a[1]));`), ['6', '6', '2', '7', '2 k']));

    it('leaves the parameters before the rest one by one', () =>
        assert.deepStrictEqual(javascript(`
    const sum = (x, ...a) => x + a[0];
    console.log([5, 6].map(sum)[1]);`), ['7']));
});

describe('a rest function called through a function type of the program', () =>
{
    it('counts and reads its arguments', () =>
        assert.deepStrictEqual(program(`
function apply(f: (a: number, b: number) => number): number { return f(4, 5); }
function applyText(f: (a: string) => string): string { return f("t"); }`, `
    console.log(apply((...xs: number[]): number => xs.length));
    console.log(apply((...xs: number[]): number => xs[0]! + xs[1]!));
    console.log(applyText((...xs: string[]): string => xs[0]! + "!"));
    console.log(applyText((...xs: any[]): string => String(xs[0]) + "?"));
    const scaled: (a: number, b: number) => number = (first: number, ...others: number[]): number => first * others[0]!;
    console.log(scaled(3, 7));
    console.log(apply((...xs) => xs.length));`), ['2', '9', 't!', 't?', '21', '2']));

    it('takes no argument, fewer than its own parameters, and more than six', () =>
        assert.deepStrictEqual(program(`
function none(f: () => number): number { return f(); }
function omitted(f: (a: number, b?: number) => number): number { return f(1); }
function one(f: (a: number) => number): number { return f(1); }
function eight(f: (a: number, b: number, c: number, d: number, e: number, g: number, h: number, i: number) => number): number { return f(1, 2, 3, 4, 5, 6, 7, 8); }`, `
    console.log(none((...xs: number[]): number => xs.length));
    console.log(omitted((...xs: number[]): number => xs.length));
    console.log(one((a: number, b?: number, ...xs: number[]): number => xs.length));
    console.log(eight((...xs: number[]): number => xs.length * 10 + xs[7]!));
    console.log(eight((a: number, ...xs: number[]): number => xs.length * 10 + xs[6]!));
    console.log(eight((a: number, b: number, c: number, d: number, e: number, g: number, h: number, ...xs: number[]): number => h * 100 + xs.length * 10 + xs[0]!));
    console.log(one((a: number, b?: number, c?: number, d?: number, e?: number, g?: number, h?: number, i?: number, ...xs: number[]): number => xs.length + a));`),
            ['0', '1', '0', '88', '78', '718', '1']));

    it('returns nothing, a boolean, or a value of any type', () =>
        assert.deepStrictEqual(program(`
function each(f: (a: number) => void): void { f(3); }
function test(f: (a: number) => boolean): boolean { return f(3); }
function value(f: (a: number) => any): any { return f(3); }`, `
    let seen = 0;
    each((...xs: number[]): void => { seen = xs.length; });
    console.log(seen);
    console.log(test((...xs: number[]): boolean => xs[0] === 3));
    console.log(value((...xs: number[]): any => xs[0]));`), ['1', 'true', '3']));

    it('is called as the property of an object, with its receiver', () =>
        assert.deepStrictEqual(program(`
interface Held { f: (a: number, b: number) => number }`, `
    const held: Held = { f: (...xs: number[]): number => xs[0]! - xs[1]! };
    console.log(held.f(9, 4));`), ['5']));

    it('still gets one array from a call whose type has the rest parameter', () =>
        assert.deepStrictEqual(program(`
function spread(f: (...xs: number[]) => number): number { return f(1, 2, 3); }`, `
    console.log(spread((...xs: number[]): number => xs.length));
    console.log(spread((first: number, second: number): number => 0) + 1);`), ['3', '1']));
});
