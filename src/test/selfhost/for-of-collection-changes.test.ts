/**
 * `for..of` over a `Map` or a `Set` that the body changes: an entry deleted before its turn is not visited, one added is.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/for-of-collection-changes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('for..of over a collection that changes, held as any', () =>
{
    it('visits what is added and not what is deleted', () =>
        assert.deepStrictEqual(runJavaScript(`
    let a = []; const s = id(new Set([1, 2, 3, 4])); a = []; for (const v of s) { a.push(v); if (v === 1) { s.delete(2); s.add(9); } if (v === 3) s.delete(1); } console.log(a.join(), s.size);
    const m = id(new Map([[1, 1], [2, 2]])); const b = []; for (const [k, v] of m) { b.push(k, v); if (k === 1) { m.delete(2); m.set(5, 5); } } console.log(b.join());`), [
            '1,3,4,9 3',
            '1,1,5,5',
        ]));

    it('goes on after clear, and visits a key deleted and added again', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map([[1, 1], [2, 2]])); const c = []; for (const [k, v] of m) { c.push(k, v); if (v === 1) { m.clear(); m.set(8, 3); m.set(1, 4); } } console.log(c.join());
    const d = id(new Set([1, 2, 3])); const e = []; let once = true; for (const v of d) { e.push(v); if (once) { once = false; d.delete(1); d.add(1); } } console.log(e.join());`), [
            '1,1,8,3,1,4',
            '1,2,3,1',
        ]));

    it('nests, and is left by break, continue and a throw', () =>
        assert.deepStrictEqual(runJavaScript(`
    const s = id(new Set([1, 2, 3])); const t = id(new Set([1, 2]));
    outer: for (const v of s) { for (const w of t) { if (w === 2) continue outer; if (v === 3) break outer; console.log(v, w); } }
    try { for (const v of s) throw new Error("stop"); } catch (e) { console.log(e.message); }
    const f = []; for (const v of s) { f.push("o" + v); for (const w of s) { f.push("i" + w); if (v === 2 && w === 3) s.delete(1); } } console.log(f.join(), s.size);`), [
            '1 1',
            '2 1',
            'stop',
            'o1,i1,i2,i3,o2,i1,i2,i3,o3,i2,i3 2',
        ]));

    it('in a generator', () =>
        assert.deepStrictEqual(runJavaScript(`
    function* walk() { const s = id(new Set([1, 2, 3])); for (const v of s) { yield v; s.delete(v); if (v < 3) s.add(v + 10); } yield s.size; }
    const g = []; for (const x of walk()) g.push(x); console.log(g.join());
    function* pairs() { const m = id(new Map([[1, 1], [2, 2]])); for (const [k, v] of m) { yield k; yield v; m.delete(2); if (k === 1) m.set(9, 1); } }
    const h = []; for (const x of pairs()) h.push(x); console.log(h.join());`), [
            '1,2,3,11,12,0',
            '1,1,9,1',
        ]));
});

describe('for..of over a typed collection that changes', () =>
{
    it('visits what is added and not what is deleted, also over keys, values and entries, and in a generator', () =>
    {
        assert.strictEqual(runProgram(`
function* walk(): Generator<number> { const s = new Set<number>([1, 2, 3]); for (const v of s) { yield v; s.delete(v); if (v < 3) s.add(v + 10); } yield s.size; const m = new Map<number, number>([[1, 5], [2, 6]]); for (const [k, v] of m) { yield k; yield v; m.delete(2); if (k === 1) m.set(9, 1); } }
export function main(): i32
{
    let a: string = "";
    const s = new Set<number>([1, 2, 3, 4]);
    for (const v of s) { a = a + v + ","; if (v === 1) { s.delete(2); s.add(9); } if (v === 3) s.delete(1); }
    console.log(a, s.size);
    const m = new Map<number, string>([[1, "a"], [2, "b"], [3, "c"]]);
    a = "";
    for (const [k, v] of m) { a = a + k + v; if (k === 1) { m.delete(2); m.set(5, "z"); } if (k === 3) { m.clear(); m.set(8, "y"); } }
    console.log(a);
    m.set(9, "x"); m.set(10, "w");
    a = "";
    for (const k of m.keys()) { a = a + k + ","; if (k === 8) m.delete(9); }
    for (const v of m.values()) { a = a + v; if (v === "y") m.set(11, "v"); }
    for (const [k, v] of m.entries()) { a = a + k + v; m.delete(11); }
    const t = new Set<string>(["p"]);
    for (const v of t.values()) { a = a + v; if (v.length < 3) t.add(v + "q"); }
    console.log(a);
    const o = new Set<number>([1, 2, 3]);
    outer: for (const v of o) { for (const w of new Set<number>([1, 2])) { if (w === 2) continue outer; if (v === 3) break outer; console.log(v, w); } }
    try { for (const v of o) throw new Error("stop"); } catch (e) { console.log("stopped"); }
    a = "";
    for (const v of o) { a = a + "o" + v; for (const w of o) { a = a + "i" + w; if (v === 2 && w === 3) o.delete(1); } }
    console.log(a, o.size);
    for (const x of walk()) console.log(x);
    return 0 as i32;
}
`), '1,3,4,9, 3\n1a3c8y\n8,10,ywv8y10wppqpqq\n1 1\n2 1\nstopped\no1i1i2i3o2i1i2i3o3i2i3 2\n1\n2\n3\n11\n12\n0\n1\n5\n9\n1\n');
    });
});

describe('for..of over a collection in .tsn', () =>
{
    it('keeps the types of what it gives, also when the collection may be absent', () =>
    {
        assert.strictEqual(runProgram(`
function total(m: Map<string, number> | undefined): number
{
    let sum = 0;
    if (m)
        for (const [key, value] of m)
        {
            sum = sum + value + key.length;
            if (value === 1) m.delete("bb");
        }
    return sum;
}
class Point { constructor(public x: number) { } }
export function main(): i32
{
    console.log(total(new Map<string, number>([["a", 1], ["bb", 2], ["ccc", 3]])), total(undefined));
    const points = new Set<Point>([new Point(1), new Point(2)]);
    for (const point of points) { if (point.x === 1) points.add(new Point(5)); console.log(point.x); }
    const flags = new Map<number, boolean>([[1, true]]);
    for (const flag of flags.values()) if (flag) console.log("on");
    let last: string = "";
    for (let text of new Set<string>(["x", "y"])) { text = text + "!"; last = last + text; }
    console.log(last);
    return 0 as i32;
}
`), '8 0\n1\n2\n5\non\nx!y!\n');
    });

    it('finds its place whatever goes: before it, at it or after it, in walks that began before and after the first removal', () =>
    {
        assert.strictEqual(runProgram(`
export function main(): i32
{
    let text: string = "", once = true, again = true;
    const s = new Set<number>([1, 2, 3, 4, 5]);
    for (const v of s)
    {
        text = text + "a" + v;
        if (v === 2) { s.delete(1); s.delete(2); s.delete(4); s.add(1); }
        if (v === 3)
            for (const w of s) { text = text + "b" + w; if (w === 3 && again) { again = false; s.delete(3); s.add(3); } if (w === 5) s.delete(1); }
        if (v === 5 && once) { once = false; s.clear(); s.add(5); s.add(7); }
    }
    console.log(text, s.size);
    text = "";
    for (const v of s) { text = text + v; if (v === 5) { s.delete(5); s.add(5); s.delete(7); } if (text.length > 4) break; }
    console.log(text);
    const m = new Map<number, string>();
    for (const [k] of m) console.log(k);
    m.set(1, "x"); m.delete(1); m.set(1, "y"); m.set(2, "z");
    for (const [k, v] of m) console.log(k, v);
    const u: any = m;
    for (const [k, v] of m) { if (k === 1) { u.delete(1); u.set(3, "w"); } console.log(k, v); }
    for (const [k, v] of u) { if (k === 2) { u.clear(); m.set(4, "q"); } console.log(k, v); }
    const e = new Map<number, string>([[1, "a"], [2, "b"], [3, "c"]]);
    text = "";
    e.forEach((v, k) => { text = text + v; if (k === 1) e.delete(1); if (k === 2) { e.set(4, "d"); e.delete(3); e.forEach(w => { text = text + "-" + w; e.delete(2); }); } });
    e.forEach((v, k) => { text = text + v; if (k === 4) { e.delete(4); e.set(5, "e"); } });
    console.log(text);
    return 0 as i32;
}
`), 'a1a2a3b3b5b3a5a5a7 2\n55555\n1 y\n2 z\n1 y\n2 z\n3 w\n2 z\n4 q\nab-b-ddde\n');
    });
});
