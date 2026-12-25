/**
 * `forEach` of a `Map` or a `Set` that its callback changes: each entry is visited once, in the order of insertion.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-each-changes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('forEach on a collection that changes', () =>
{
    it('visits every entry when some are deleted', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map()); for (let i = 0; i < 12; i++) m.set("k" + i, i); let seen = 0; m.forEach((v, k) => { if (v < 3) m.delete(k); seen++; }); console.log(m.size, seen);
    const s = id(new Set([1, 2, 3, 4, 5, 6])); const order = []; s.forEach((v) => { order.push(v); if (v === 3) s.delete(1); if (v === 4) s.delete(6); }); console.log(order.join(), s.size);`), [
            '9 12',
            '1,2,3,4,5 4',
        ]));

    it('goes on after clear and visits what is added', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map([[1, 1], [2, 2], [3, 3]])); const order = []; m.forEach((v, k) => { order.push(k); if (v === 2) { m.clear(); m.set(7, 7); m.set(2, 0); } }); console.log(order.join(), m.size);
    const s = id(new Set([1, 2])); const all = []; s.forEach((v) => { all.push(v); if (v < 5) s.add(v + 2); }); console.log(all.join());
    const c = id(new Set([1, 2, 3])); const left = []; c.forEach((v) => { left.push(v); if (v === 2) { c.clear(); c.add(8); c.add(9); } }); console.log(left.join(), c.size);`), [
            '1,2,7,2 2',
            '1,2,3,4,5,6',
            '1,2,8,9 2',
        ]));

    it('visits a key again when it is deleted and added', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map([["a", 1], ["b", 2]])); const order = []; m.forEach((v, k) => { order.push(k + v); if (v === 1) { m.delete("a"); m.set("a", 9); } }); console.log(order.join());`), [
            'a1,b2,a9',
        ]));

    it('keeps the place of each walk when they are nested', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map([[1, 1], [2, 2], [3, 3], [4, 4]])); const order = [];
    m.forEach((v, k) => { order.push("o" + k); m.forEach((w, j) => { order.push("i" + j); if (k === 2 && j === 3) { m.delete(1); m.delete(3); } }); }); console.log(order.join());`), [
            'o1,i1,i2,i3,i4,o2,i1,i2,i3,i4,o4,i2,i4',
        ]));

    it('works again after a callback threw', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map([[1, 1], [2, 2], [3, 3]])); try { m.forEach((v) => { if (v === 2) throw new Error("stop"); }); } catch (e) { console.log(e.message); }
    const order = []; m.forEach((v, k) => { order.push(k); m.delete(k); }); console.log(order.join(), m.size);`), [
            'stop',
            '1,2,3 0',
        ]));

    it('typed: the same', () =>
    {
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const m = new Map<string, number>();
    for (let i = 0; i < 12; i++) m.set("k" + i, i);
    let seen = 0;
    m.forEach((v, k) => { if (v < 3) m.delete(k); seen++; });
    console.log(m.size, seen);
    const s = new Set<number>([1, 2, 3, 4, 5, 6]);
    let order: string = "";
    s.forEach((v) => { order = order + v; if (v === 3) s.delete(1); if (v === 4) s.delete(6); });
    console.log(order, s.size);
    const n = new Map<number, number>([[1, 1], [2, 2], [3, 3], [4, 4]]);
    order = "";
    n.forEach((v, k) => { order = order + "o" + k; n.forEach((w, j) => { order = order + "i" + j; if (k === 2 && j === 3) { n.delete(1); n.delete(3); } }); });
    console.log(order);
    const c = new Set<string>(["a", "b"]);
    order = "";
    c.forEach((v) => { order = order + v; if (order === "a") { c.clear(); c.add("z"); c.add("a"); } if (v === "z") { c.delete("a"); c.add("a"); } });
    console.log(order, c.size);
    try { c.forEach((v) => { throw new Error("stop"); }); } catch (e) { console.log("stopped"); }
    order = "";
    c.forEach((v) => { order = order + v; c.delete(v); });
    console.log(order, c.size);
    return 0 as i32;
}
`), '9 12\n12345 4\no1i1i2i3i4o2i1i2i3i4o4i2i4\naza 2\nstopped\nza 0\n');
    });
});
