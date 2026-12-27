/**
 * The number or the boolean a call gives, held as `any`: it is boxed wherever it goes. In a declared variable (`const n: any = s.indexOf("b")`)
 * the call was typed `any` too, and its bare result was read as a value (`undefined`, `true` or a crash).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-from-call.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const run = (body: string, before = ''): string[] =>
    runProgram(`${before}
export function main(): i32
{
    const s = "abc"; const xs = [1, 2, 3];
    ${body}
    return 0 as i32;
}
`).trimEnd().split('\n');

describe('the result of a call held as any', () =>
{
    it('a variable holds the number of a text method', () =>
        assert.deepStrictEqual(run(`
    const a: any = s.charCodeAt(0); const b: any = s.indexOf("b"); const c: any = s.lastIndexOf("c"); const d: any = s.codePointAt(1); const e: any = s.length;
    const f: unknown = s.indexOf("b");
    console.log(a, b, c, d, e, typeof f);`), ['97 1 2 98 3 number']));

    it('a variable holds the number of a list method', () =>
        assert.deepStrictEqual(run(`
    const a: any = xs.indexOf(2); const b: any = xs.lastIndexOf(3); const c: any = xs.findIndex(x => x === 3); const d: any = xs.push(9);
    console.log(a, b, c, d);`), ['1 2 2 4']));

    it('a variable holds a boolean', () =>
        assert.deepStrictEqual(run(`
    const a: any = xs.includes(2); const b: any = s.includes("z"); const c: any = s.startsWith("a"); const d: any = xs.some(x => x > 2); const e: any = xs.every(x => x > 2);
    console.log(a, b, c, d, e);`), ['true false true true false']));

    it('a variable holds what a map or a set answers', () =>
        assert.deepStrictEqual(run(`
    const m = new Map<string, number>([["k", 7]]); const u = new Set<number>([4]);
    const a: any = m.size; const b: any = m.get("k"); const c: any = m.has("k"); const d: any = u.has(4); const e: any = m.delete("k");
    console.log(a, b, c, d, e);`), ['1 7 true true true']));

    it('a variable holds what a function of the runtime answers', () =>
        assert.deepStrictEqual(run(`
    const a: any = Math.max(1, 2); const b: any = parseInt("12"); const c: any = Number("4"); const d: any = isNaN(3); const e: any = String(4);
    console.log(a, b, c, d, e);`), ['2 12 4 false 4']));

    it('calculates with it in a loop, and at the top of a module', () =>
        assert.deepStrictEqual(run(`
    let sum: any = 7;
    for (let i = 0; i < 3; i++) { const c: any = s.charCodeAt(i); sum = sum + c; }
    console.log(sum, found, held);`, 'const found: any = "abc".indexOf("c");\nconst held: any = [1, 2].includes(2);'), ['301 2 true']));

    it('an argument, a returned value, a field, an element and a property hold it', () =>
        assert.deepStrictEqual(run(`
    const e: any[] = [s.charCodeAt(0), xs.includes(2)]; e.push(xs.indexOf(2)); e[1] = xs.indexOf(3);
    const o: any = { p: s.charCodeAt(0), q: xs.includes(2) }; o.r = s.indexOf("c");
    console.log(id(s.charCodeAt(0)), id(xs.includes(2)), result(s), new Holder(s).a, e[0], e[1], e[2], o.p, o.q, o.r);`, `
function id(x: any): any { return x; }
function result(s: string): any { return s.charCodeAt(0); }
class Holder { a: any; constructor(s: string) { this.a = s.indexOf("b"); } }`), ['97 true 97 1 97 2 1 97 true 2']));

    it('a list, a text and an object keep what they are', () =>
        assert.deepStrictEqual(run(`
    const a: any = xs.slice(1); const b: any = s.toUpperCase(); const c: any = make(); const d: any = xs.find(x => x === 9); const e: any = maybe(false);
    console.log(a, b, c.n, d, e);`, `
class P { n = 4; }
function make(): P { return new P(); }
function maybe(b: boolean): string | undefined { return b ? "y" : undefined; }`), ['[ 2, 3 ] ABC 4 undefined undefined']));
});
