/**
 * `new Map(iterable)`, `new Set(iterable)` and the weak ones: what is no array is walked as `for..of` walks it.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-from-iterable.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('a collection made from an iterable', () =>
{
    it('takes an object with an iterator', () =>
        assert.deepStrictEqual(runJavaScript(`
    const it = (l, log) => { let n = 0; return { [Symbol.iterator]() { return { next() { return n < l.length ? { value: l[n++], done: false } : { value: undefined, done: true }; }, return() { log.push('closed'); return {}; } }; } }; };
    
    const log = [];
    const m = new Map(it([["a", 1], ["b", 2]], log)); console.log(m.size, m.get("b"), log.length);
    const s = new Set(it([1, 2, 1], log)); console.log(s.size, s.has(2));
    const k = {}; console.log(new WeakMap(it([[k, 7]], log)).get(k), new WeakSet(it([k], log)).has(k));`), [
            '2 2 0',
            '2 true',
            '7 true',
        ]));

    it('takes another collection, a string or a generator', () =>
        assert.deepStrictEqual(runJavaScript(`
    function* numbers() { yield 1; yield 2; yield 2; }
    console.log(new Map(id(new Map([["a", 1]]))).get("a"), new Set(id(new Set([4]))).has(4));
    console.log(new Set("aba").size, new Set(id("aba")).has("b"), new Set(numbers()).size, new Set(id(numbers())).size);`), [
            '1 true',
            '2 true 2 2',
        ]));

    it('takes the entries that are objects', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = new Map(id([id({ 0: "a", 1: 5 }), ["b", 6]])); console.log(m.get("a"), m.get("b"), m.size);
    console.log(new Map(id([["x"]])).has("x"), new Map(id([[]])).size);`), [
            '5 6 2',
            'true 1',
        ]));

    it('refuses what is not iterable and an entry that is no object', () =>
        assert.deepStrictEqual(runJavaScript(`
    const kind = (f) => { try { f(); return 'none'; } catch (e) { return e instanceof TypeError; } };
    
    console.log(kind(() => new Map(id(5))), kind(() => new Set(id({}))), kind(() => new WeakMap(id(true))), kind(() => new WeakSet(id(1))));
    console.log(kind(() => new Map(id([1]))), kind(() => new Map(id("ab"))), kind(() => new Map(id([null]))), kind(() => new Map(id(new Set([1])))));
    console.log(kind(() => new Map(5)), kind(() => new Set(5)), kind(() => new Map([1, 2])));
    console.log(new Map(id(null)).size, new Set(id(undefined)).size, new Map(null).size);`), [
            'true true true true',
            'true true true true',
            'true true true',
            '0 0 0',
        ]));

    it('closes the iterator at an entry that is no object', () =>
        assert.deepStrictEqual(runJavaScript(`
    const it = (l, log) => { let n = 0; return { [Symbol.iterator]() { return { next() { return n < l.length ? { value: l[n++], done: false } : { value: undefined, done: true }; }, return() { log.push('closed'); return {}; } }; } }; };
    const kind = (f) => { try { f(); return 'none'; } catch (e) { return e instanceof TypeError; } };
    
    const log = []; console.log(kind(() => new Map(it([["a", 1], 3], log))), log.join());`), [
            'true closed',
        ]));

    it('works for the constructors as values', () =>
        assert.deepStrictEqual(runJavaScript(`
    const it = (l, log) => { let n = 0; return { [Symbol.iterator]() { return { next() { return n < l.length ? { value: l[n++], done: false } : { value: undefined, done: true }; }, return() { log.push('closed'); return {}; } }; } }; };
    const kind = (f) => { try { f(); return 'none'; } catch (e) { return e instanceof TypeError; } };
    
    const M = id(Map), T = id(Set), log = [];
    console.log(new M(it([["a", 1]], log)).get("a"), new M([["a", 1]]).size, new T(it([1, 1], log)).size, kind(() => new M(5)), kind(() => new T(5)));`), [
            '1 1 1 true true',
        ]));

    it('typed: from an any, a string and a generator', () =>
    {
        assert.strictEqual(runProgram(`
function* numbers(): Generator<number> { yield 1; yield 2; yield 2; }
export function main(): i32
{
    const held: any = new Map<string, number>([["a", 1]]);
    const m = new Map<string, number>(held);
    console.log(m.size, m.get("a")! + 1);
    const letters = new Set("aba");
    for (const letter of letters) console.log(letter.toUpperCase());
    const n = new Set(numbers());
    let sum = 0;
    for (const x of n) sum = sum + x;
    console.log(n.size, sum);
    return 0 as i32;
}
`), '1 2\nA\nB\n2 3\n');
    });

    it('says that a replaced method which adds is not called yet', () =>
    {
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const prototype: any = Map.prototype;
    prototype.set = (): any => { throw new TypeError("mine"); };
    const endless: any = { [Symbol.iterator]() { return { next() { return { value: [], done: false }; } }; } };
    try { new Map(endless); } catch (e) { console.log((e as Error).message); }
    return 0 as i32;
}
`), "A replaced 'set' is not called for what a collection is made from yet\n");
    });

    it('goes on where nothing is added, even when that method is replaced', () =>
    {
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const maps: any = Map.prototype, sets: any = WeakSet.prototype;
    maps.set = (): any => undefined; sets.add = (): any => undefined;
    const none: any = [], one: any = [[1, 2]], list: any = [{}], absent: any = undefined;
    console.log(new Map(none).size, new Map(absent).size, new WeakSet(none) instanceof WeakSet);
    try { new Map(one); } catch (e) { console.log((e as Error).message); }
    try { new WeakSet(list); } catch (e) { console.log((e as Error).message); }
    maps.set = 1;
    try { new Map(none); } catch (e) { console.log((e as Error).message); }
    return 0 as i32;
}
`), "0 0 true\nA replaced 'set' is not called for what a collection is made from yet\nA replaced 'add' is not called for what a collection is made from yet\nA replaced 'set' is not called for what a collection is made from yet\n");
    });
});
