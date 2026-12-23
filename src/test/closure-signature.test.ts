/**
 * Every closure is called through one signature, whatever it declares and however many arguments a call gives (closure-entry.ts).
 * WebAssembly checks it at each call, and traps when the two differ; native code only happens to work then.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/closure-signature.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { noWasmToolchain, runWasm } from './support/run-wasm.js';
import { runProgram } from './selfhost/run-program.js';

/** programs whose `check` returns 0, or the number of what went wrong */
const programs: [string, string][] = [
    ['sort with a comparator', `
function check(): number
{
    const xs: number[] = [3, 1, 2];
    xs.sort((a, b) => a - b);
    return xs[0] === 1 && xs[1] === 2 && xs[2] === 3 ? 0 : 1;
}`],
    ['filter, map and forEach', `
function check(): number
{
    const xs: number[] = [3, 1, 2];
    if (xs.filter(x => x > 1).length !== 2)
        return 1;
    const doubled = xs.map((x, i) => x * 2 + i);
    if (doubled[0] !== 6 || doubled[2] !== 6)
        return 2;
    let sum = 0;
    xs.forEach(x => { sum += x; });
    return sum === 6 ? 0 : 3;
}`],
    ['the default sort of an array held as any', `
function check(): number
{
    const xs: any = ["c", "a", "b"];
    xs.sort();
    if (xs[0] !== "a" || xs[2] !== "c")
        return 1;
    const by: any = (a: any, b: any) => a < b ? 1 : -1;
    xs.sort(by);
    return xs[0] === "c" && xs[2] === "a" ? 0 : 2;
}`],
    ['a closure with captures', `
function adder(by: number): (n: number) => number
{
    return n => n + by;
}
function check(): number
{
    let calls = 0;
    const count = () => { calls++; return calls; };
    count();
    count();
    if (calls !== 2)
        return 1;
    const add = adder(5);
    return add(1) === 6 && [1, 2].map(adder(10))[1] === 12 ? 0 : 2;
}`],
    ['a function and a method used as callbacks', `
class Scale
{
    by: number;
    constructor(by: number) { this.by = by; }
    static twice(n: number): number { return n * 2; }
    times(n: number): number { return n * this.by; }
}
function half(n: number): number { return n / 2; }
function check(): number
{
    const xs: number[] = [2, 4];
    if (xs.map(half)[1] !== 2)
        return 1;
    if (xs.map(Scale.twice)[1] !== 8)
        return 2;
    const scale = new Scale(3);
    if (xs.map(n => scale.times(n))[1] !== 12)
        return 3;
    const held: any = new Scale(5);
    return held.times(2) === 10 ? 0 : 4;
}`],
    ['more than 6 parameters', `
function check(): number
{
    let last = 0;
    const seven = (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => { last = g; return a + g; };
    if (seven(1, 2, 3, 4, 5, 6, 7) !== 8 || last !== 7)
        return 1;
    const ten = (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => a + b * 10 + g * 100 + j * 1000;
    if (ten(1, 2, 3, 4, 5, 6, 7, 8, 9, 10) !== 10721)
        return 2;
    // a call that gives fewer than are declared, or more: the rest is undefined, or ignored
    const any9: any = (a: any, b: any, c: any, d: any, e: any, f: any, g: any, h: any, i: any) => i === undefined ? (h === undefined ? (c === undefined ? 1 : 2) : 3) : i;
    if (any9(1, 2) !== 1)
        return 3;
    if (any9(1, 2, 3, 4, 5, 6, 7) !== 2)
        return 4;
    if (any9(1, 2, 3, 4, 5, 6, 7, 8) !== 3)
        return 5;
    if (any9(1, 2, 3, 4, 5, 6, 7, 8, 9) !== 9)
        return 6;
    if (any9(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11) !== 9)
        return 7;
    const one: any = (a: any) => a;
    return one(1, 2, 3, 4, 5, 6, 7, 8) === 1 ? 0 : 8;
}`],
    ['rest parameters', `
function check(): number
{
    const count: any = (first: any, ...rest: any[]) => rest.length;
    if (count(1) !== 0 || count(1, 2, 3) !== 2 || count(1, 2, 3, 4, 5, 6, 7, 8, 9) !== 8)
        return 1;
    const late: any = (a: any, b: any, c: any, d: any, e: any, f: any, g: any, ...rest: any[]) => rest.length;
    return late(1, 2, 3, 4, 5, 6, 7, 8, 9) === 2 ? 0 : 2;
}`],
];

describe('closures called in WebAssembly', { skip: noWasmToolchain }, () =>
{
    for (const [name, source] of programs)
        it(name, () => assert.equal(runWasm(`${source}\nexport function main(): i32\n{\n    return check() as i32;\n}\n`), 0));
});

describe('closures called natively', () =>
{
    for (const [name, source] of programs.slice(-2))
        it(name, () => assert.equal(runProgram(`${source}\nexport function main(): i32\n{\n    console.log(check());\n    return 0 as i32;\n}\n`).trim(), '0'));
});
