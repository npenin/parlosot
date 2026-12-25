/**
 * `WeakMap` and `WeakSet`, which are the runtime `Map` and `Set`, are told apart from them.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/weak-collections.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('weak collections', () =>
{
    it('are no Map and no Set held as any', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map()); const w = id(new WeakMap()); const s = id(new Set()); const v = id(new WeakSet());
    console.log(m instanceof Map, w instanceof Map, m instanceof WeakMap, w instanceof WeakMap);
    console.log(s instanceof Set, v instanceof Set, s instanceof WeakSet, v instanceof WeakSet);
    console.log(m.constructor === Map, w.constructor === WeakMap, s.constructor === Set, v.constructor === WeakSet);
    console.log(w.size, v.size, typeof w.forEach, typeof w.clear, typeof v.values);`), [
            'true false false true',
            'true false false true',
            'true true true true',
            'undefined undefined undefined undefined undefined',
        ]));

    it('keep their keys by identity', () =>
        assert.deepStrictEqual(runJavaScript(`
    const w = id(new WeakMap()); const keys = []; for (let i = 0; i < 40; i++) { const k = { i: i }; keys.push(k); w.set(k, i); }
    let sum = 0; for (let i = 0; i < 40; i++) sum += w.get(keys[i]); console.log(sum, w.has({ i: 1 }), w.delete(keys[3]), w.has(keys[3]), w.get(keys[39]));
    const v = id(new WeakSet()); v.add(keys[0]); console.log(v.has(keys[0]), v.has(keys[1]));`), [
            '780 false true false 39',
            'true false',
        ]));

    it('made from a value of the program too', () =>
        assert.deepStrictEqual(runJavaScript(`
    const make = id(WeakMap); const w = new make(); console.log(w instanceof WeakMap, w instanceof Map); const k = {}; w.set(k, 2); console.log(w.get(k));
    const makeSet = id(WeakSet); const v = new makeSet(); console.log(v instanceof WeakSet, v instanceof Set);`), [
            'true false',
            '2',
            'true false',
        ]));

    it('printed and iterated as what they are', () =>
        assert.deepStrictEqual(runJavaScript(`
    const w = id(new WeakMap()); const v = id(new WeakSet()); console.log(w, v); w.set({}, 1); console.log([w]);
    for (const x of [w, v]) { try { for (const y of x) console.log("entry"); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            'WeakMap { <items unknown> } WeakSet { <items unknown> }',
            '[ WeakMap { <items unknown> } ]',
            'true',
            'true',
        ]));

    it('printed and iterated as what they are', () =>
        assert.deepStrictEqual(runJavaScript(`
    const w = id(new WeakMap()); const v = id(new WeakSet()); console.log(w, v); w.set({}, 1); console.log([w]);
    for (const x of [w, v]) { try { for (const y of x) console.log("entry"); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            'WeakMap { <items unknown> } WeakSet { <items unknown> }',
            '[ WeakMap { <items unknown> } ]',
            'true',
            'true',
        ]));

    it('typed: told apart once held as any', () =>
    {
        assert.strictEqual(runProgram(`
class Key { n: number = 1; }
export function main(): i32
{
    const keys: Key[] = [];
    const weak = new WeakMap<Key, number>();
    for (let i = 0; i < 20; i++) { keys.push(new Key()); weak.set(keys[i]!, i); }
    const set = new WeakSet<Key>([keys[0]!]);
    console.log(weak.get(keys[7]!), weak.has(new Key()), set.has(keys[0]!), set.has(keys[1]!));
    const values: any[] = [weak, set, new Map<Key, number>(), new Set<Key>()];
    for (const v of values)
        console.log(v instanceof WeakMap, v instanceof Map, v instanceof WeakSet, v instanceof Set);
    return 0 as i32;
}
`), '7 false true false\ntrue false false false\nfalse false true false\nfalse true false false\nfalse false false true\n');
    });
});
