/**
 * A function declared further down without a return type: a call above it sees what its body returns.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/later-functions.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const lines = (source: string): string[] => runProgram(source).trim().split('\n');

describe('a function without a return type, called before its declaration', () =>
{
    it('gives what its body returns: a number, an object, a string, an any', () =>
        assert.deepStrictEqual(lines(`
export function main(): i32
{
    console.log(double(2) + 1);
    console.log(made(3).a, text(4).length);
    const v: any = outer(6); console.log(v.a);
    log(5);
    return 0 as i32;
}
function outer(x: number): any { if (x > 0) return held(x); return undefined; }
function double(x: number) { return x * 2; }
function made(x: number) { return { a: x }; }
function text(x: number) { return "t" + x; }
function held(x: number) { const o: any = { a: x }; return o as any; }
function log(x: number) { console.log("log", x); }`), ['5', '3 2', '6', 'log 5']));

    it('follows a chain of them, and leaves a parameter of the same name alone', () =>
        assert.deepStrictEqual(lines(`
let count = 0;
function use(later: (x: number) => string): string { return later(1); }
export function main(): i32
{
    console.log(use(x => "p" + x), chain(2));
    const f = later;
    console.log(f(5), count);
    return 0 as i32;
}
function chain(x: number) { return later(x) + 0.5; }
function later(x: number) { count++; return x * 2; }`), ['p1 4.5', '10 2']));

    it('works for async functions and generators', () =>
        assert.deepStrictEqual(lines(`
export async function main()
{
    const v = await later(2); console.log(v + 1);
    for (const x of upTo(2)) console.log(x);
}
async function later(x: number) { return x * 2; }
function* upTo(n: number) { for (let i = 0; i < n; i++) yield i; }`), ['5', '0', '1']));
});
