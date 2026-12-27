/**
 * A method of a built-in prototype the program replaces, called on a value whose type is known: the call is that of the program's function. What the compiler makes of
 * the call (`xs.indexOf(v)` is a `findIndex`, `n.toString(16)` a function of the runtime) does not show.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-typed-calls.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const run = (body: string, before = ''): string[] =>
    runProgram(`${before}
let log = "";
function note(name: string): number { log = log + name; return 2; }
export function main(): i32
{
    const A = Array.prototype as any; const S = String.prototype as any;
    const xs = [1, 2, 3]; const s = "hello";
    ${body}
    return 0 as i32;
}
`).trimEnd().split('\n');

describe('typed calls of a replaced built-in method', () =>
{
    it('an array: the methods written with another one', () =>
        assert.deepStrictEqual(run(`
    const show = (): void => console.log(xs.indexOf(2), xs.includes(3), xs.join("-"), xs.toString(), xs.find(x => x > 1), [[1], [2, 3]].flat().length);
    show();
    A.indexOf = function (x: any): any { return x + this.length * 10; }; A.includes = function (): any { return false; };
    A.join = function (sep: any): any { return "J" + sep; }; A.toString = function (): any { return "T"; };
    A.find = function (f: any): any { return f(1) ? 71 : 72; }; A.flat = function (): any { return []; };
    show();`), ['1 true 1-2-3 1,2,3 2 3', '32 false J- T 72 0']));

    it('an array: callbacks, spread arguments and results nobody reads', () =>
        assert.deepStrictEqual(run(`
    const more = [6, 7]; const words = ["b", "a"];
    A.map = function (f: any): any { return [f(10)]; }; A.push = function (...given: any[]): any { return given.length; };
    A.forEach = function (f: any): any { f("each"); }; A.sort = function (f: any): any { return [typeof f]; };
    A.reduce = function (f: any, start: any): any { return f(100, 1); };
    words.forEach(w => { log = log + w; });
    console.log(xs.map(x => x * 2)[0], xs.push(...more, 9), xs.length, log, words.sort()[0], xs.reduce((a, b) => a + b, 0));`), ['20 3 3 each undefined 101']));

    it('a string, a number, a boolean, a regular expression and a typed array', () =>
        assert.deepStrictEqual(run(`
    const re = /x/; const bytes = new Uint8Array(3); const yes = xs.length > 1;
    const show = (): void => console.log(s.trim(), s.split("l").length, s.replace("l", "L"), s.replace(/l/g, "L"), s.replace("e", m => m + m), s.charCodeAt(0), (255).toString(16), yes.toString(), re.test("x"), bytes.indexOf(0));
    show();
    S.trim = function (): any { return "T"; }; S.split = function (): any { return ["x"]; }; S.charCodeAt = function (i: any): any { return i + 7; };
    S.replace = function (p: any, r: any): any { return this.length + typeof p + typeof r; };
    (Number.prototype as any).toString = function (radix: any): any { return "N" + radix; }; (Boolean.prototype as any).toString = function (): any { return "B"; };
    (RegExp.prototype as any).test = function (): any { return false; }; (Uint8Array.prototype as any).indexOf = function (): any { return 55; };
    show();`), ['hello 3 heLlo heLLo heello 104 ff true true 0', 'T 1 5stringstring 5objectstring 5stringfunction 7 N16 B false 55']));

    it('the receiver, then the arguments, are evaluated once', () =>
        assert.deepStrictEqual(run(`
    const list = (): number[] => { log = log + "r"; return [4, 5, 2]; };
    console.log(list().indexOf(note("a")), log); log = "";
    A.indexOf = function (x: any): any { log = log + "!"; return x; };
    console.log(list().indexOf(note("a")), log);`), ['2 ra', '2 ra!']));

    it('an absent receiver is still not called', () =>
        assert.deepStrictEqual(run(`
    const maybe = (there: boolean): number[] | undefined => there ? [1, 2] : undefined;
    A.join = function (): any { log = log + "!"; return "J"; };
    console.log(maybe(true)?.join("+"), maybe(false)?.join("+"), log);`), ['J undefined !']));

    it('a receiver reached through ?. calls it', () =>
        assert.deepStrictEqual(run(`
    const maybe = (there: boolean): number[] | undefined => there ? [1, 2] : undefined;
    A.indexOf = function (x: any): any { log = log + "!"; return x + this.length * 10; }; A.find = function (f: any): any { return f(1) ? 71 : 72; };
    console.log(maybe(true)?.indexOf(note("a")), maybe(true)?.find(x => x > 5), log, maybe(false)?.indexOf(note("a")) === 1, maybe(false)?.find(x => x > 0) === 71, log);`), ['22 72 a! false false a!']));

    it('a statement behind ?., whose result nobody reads', () =>
        assert.deepStrictEqual(run(`
    const m = new Map<string, number[]>([["a", [1]]]); const absent = m.get("b");
    const add = (v: number): void => { m.get("a")?.unshift(v); m.get("a")?.push(v); absent?.push(v); };
    add(2); console.log(m.get("a"));
    A.unshift = function (v: any): any { console.log("unshift", v); return "text"; };
    add(3); console.log(m.get("a"), absent);`), ['[ 2, 1, 2 ]', 'unshift 3', '[ 2, 1, 2, 3 ] undefined']));

    it('a result that does not fit the type is a TypeError', () =>
        assert.deepStrictEqual(run(`
    A.map = function (): any { return "text"; };
    try { console.log(xs.map(x => x).length); } catch (e) { console.log(e instanceof TypeError, (e as Error).message); }
    xs.map(x => x);
    console.log("not read");`), ["true The method 'map' the program put in a built-in prototype returned a string, this call needs an array", 'not read']));

    it('a deleted method is no function', () =>
        assert.deepStrictEqual(run(`
    delete A.reverse;
    try { xs.reverse(); console.log("no"); } catch (e) { console.log(e instanceof TypeError, (e as Error).message); }`), ['true reverse is not a function']));

    it('the functions of a built-in are not its methods', () =>
        assert.deepStrictEqual(run(`
    S.at = function (): any { return "A"; };
    console.log(String.fromCharCode(65), Array.isArray(xs), Number.isInteger(4), s.at(0));`), ['A true true A']));
});
