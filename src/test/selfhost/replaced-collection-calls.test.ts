/**
 * A method of `Map`, `Set`, `WeakMap` or `WeakSet` the program replaces, called on a collection whose type is known: the program's function takes the place of the method
 * in the table each compiled copy of the class has (collection-tables.tsn, whose layout this checks too).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-collection-calls.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const run = (body: string): string[] =>
    runProgram(`
let log = "";
class P { x: number = 1; }
export function main(): i32
{
    const M = Map.prototype as any; const S = Set.prototype as any;
    ${body}
    return 0 as i32;
}
`).trimEnd().split('\n');

describe('typed calls of a replaced method of a collection', () =>
{
    it('get and has, for the types of keys and values', () => assert.deepStrictEqual(run(`
    const p = new P();
    const a = new Map<string, number>([["k", 1]]); const b = new Map<number, string>([[1, "one"]]); const c = new Map<number, number>([[1, 2.5]]); const d = new Map<number, boolean>([[1, true]]);
    const e = new Map<string, P>(); e.set("p", p); const s = new Set<number>([3]); const t = new Set<string>(["t"]);
    const show = (): void => console.log(a.get("k"), b.get(1), c.get(1), d.get(1), e.get("p") === p, c.get(9), a.has("k"), b.has(1), s.has(3), t.has("t"), a.size);
    show();
    M.get = function (k: any): any { return k === 9 ? undefined : this === a ? 70 : this === b ? "B" + k : this === c ? this.size + k : this === d ? false : p; };
    M.has = function (k: any): any { return k === 1; }; S.has = function (v: any): any { return v === 3; };
    show();`), ['1 one 2.5 true true undefined true true true true 1', '70 B1 2 false true undefined false true true false 1']));

    it('set, add, delete, clear and forEach', () => assert.deepStrictEqual(run(`
    const a = new Map<string, number>(); const s = new Set<number>(); const set = M.set; const add = S.add;
    M.set = function (k: any, v: any): any { log = log + "s"; return set.call(this, k + "!", v); }; S.add = function (v: any): any { log = log + "a"; return add.call(this, v + 1); };
    a.set("k", 1); s.add(1); console.log(a.set("z", 3) === a, s.add(4) === s, a.has("k!"), s.has(2), a.size, s.size, log); log = "";
    M.delete = function (): any { log = log + "d"; }; S.delete = function (): any { log = log + "D"; return true; }; M.clear = function (): any { log = log + "c"; };
    M.forEach = function (f: any): any { f(9, "each"); }; S.forEach = function (f: any): any { f(100); };
    a.delete("k!"); a.clear(); a.forEach((v, k) => { log = log + k + v; }); s.forEach(v => { log = log + v; }); console.log(s.delete(7), log, a.size);`),
        ['true true true true 2 2 sasa', 'true dceach9100D 2']));

    it('a copy of the class whose first instance comes after the change, and the entries given to new', () => assert.deepStrictEqual(run(`
    const set = M.set; M.has = function (): any { return true; }; M.set = function (k: any, v: any): any { log = log + k; return set.call(this, k, v); };
    const late = new Map<boolean, number>([[true, 5]]); console.log(late.has(false), late.get(true), log);`), ['true 5 true']));

    it('keys and values that are integers', () => assert.deepStrictEqual(run(`
    const a = new Map<i32, i32>(); a.set(1 as i32, 2 as i32); const s = new Set<i32>(); s.add(4 as i32); const b = new Map<string, i32>(); b.set("k", 6 as i32);
    const show = (): void => console.log(a.get(1 as i32), a.has(1 as i32), s.has(4 as i32), b.get("k"));
    show(); M.get = function (k: any): any { return 40; }; M.has = function (k: any): any { return k !== 1; }; S.has = function (v: any): any { return v === 5; }; show();`), ['2 true true 6', '40 false false 40']));

    it('a WeakMap and a WeakSet have methods of their own', () => assert.deepStrictEqual(run(`
    const p = new P(); const w = new WeakMap<P, number>(); w.set(p, 5); const m = new Map<P, number>(); m.set(p, 6); const ws = new WeakSet<P>(); ws.add(p); const s = new Set<P>(); s.add(p);
    const show = (): void => console.log(w.get(p), m.get(p), ws.has(p), s.has(p));
    show(); (WeakMap.prototype as any).get = function (): any { return 55; }; (WeakSet.prototype as any).has = function (): any { return false; }; show();
    M.get = function (): any { return 66; }; S.has = function (): any { return false; }; show();`), ['5 6 true true', '55 6 false true', '55 66 false false']));

    it('a result that does not fit is a TypeError, a deleted method is no function', () => assert.deepStrictEqual(run(`
    const a = new Map<string, number>([["k", 1]]); const c = new Map<number, number>([[1, 2]]);
    const attempt = (f: () => void): void => { try { f(); console.log("no error"); } catch (e) { console.log(e instanceof TypeError); } };
    M.get = function (): any { return "text"; }; M.has = function (): any { return 1; }; M.set = function (): any { };
    attempt(() => { console.log(a.get("k")); }); attempt(() => { console.log(c.get(1)); }); attempt(() => { console.log(a.has("k")); });
    attempt(() => { a.set("k", 2); }); attempt(() => { console.log(a.set("k", 2).size); });
    delete M.get; attempt(() => { console.log(a.get("k")); });`), ['true', 'true', 'true', 'no error', 'true', 'true']));

    it("a 'use native' file calls the methods of the class", () => assert.deepStrictEqual(runProgram(`
import { probe } from './fast.js';
export function main(): i32
{
    (Map.prototype as any).get = function (): any { return 50; }; (Map.prototype as any).has = function (): any { return false; }; (Map.prototype as any).clear = function (): any { };
    (Array.prototype as any).indexOf = function (): any { return 60; }; (Set.prototype as any).add = function (): any { };
    const m = new Map<string, number>([["k", 1]]); console.log(probe(m), m.get("k"), [1].indexOf(1), m.size);
    return 0 as i32;
}
`, { 'fast.ts': `'use native';
export function probe(m: Map<string, number>): string
{
    const c = new Map<number, number>(); c.set(1, 2); const s = new Set<number>(); s.add(1); s.add(2);
    const text = m.get("k") + " " + m.has("k") + " " + c.get(1) + " " + s.has(2) + " " + [5, 1].indexOf(1); c.clear();
    return text + " " + c.size;
}
` }).trimEnd(), '1 true 2 true 1 0 50 60 1'));

    it('behind ?.', () => assert.deepStrictEqual(run(`
    const maybe = (there: boolean): Map<string, number> | undefined => there ? new Map<string, number>([["k", 1]]) : undefined;
    M.get = function (): any { log = log + "g"; return 8; }; M.delete = function (): any { log = log + "d"; return true; };
    console.log(maybe(true)?.get("k"), maybe(true)?.delete("k"), log, maybe(false)?.get("k") === 8, maybe(false)?.delete("k") === true, log);`), ['8 true gd false false gd']));

    it('the runtime does not call them for its own work, and a constructor does', () => assert.deepStrictEqual(runProgram(`
export function main(): i32
{
    let log = "";
    const s = new Set<number>([1, 2]); const t = new Set<number>([2, 3]); const m = new Map<string, number>([["a", 1]]);
    for (const [prototype, name] of [[Set.prototype, "add"], [Set.prototype, "has"], [Map.prototype, "set"], [Map.prototype, "get"], [Map.prototype, "has"]] as [any, string][])
    {
        const original = prototype[name];
        prototype[name] = function (...given: any[]): any { log = log + name + " "; return original.apply(this, given); };
    }
    const joined = s.union(t);
    const copy = structuredClone({ a: s, b: s }); const copied = structuredClone(m);
    console.log(log === "", joined.size, copy.a === copy.b, copy.a.size, copied.size);
    new Set<number>([5]); new Map<string, number>([["q", 1]]);
    console.log(log);
    return 0 as i32;
}
`).trimEnd().split('\n').map(line => line.trimEnd()), ['true 3 true 2 1', 'add set']));
});
