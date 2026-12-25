/**
 * `Map.prototype`, `Set.prototype`, `WeakMap.prototype` and `WeakSet.prototype`: objects whose methods check their receiver.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-prototypes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('the prototypes of the collections', () =>
{
    it('have the methods and their length', () =>
        assert.deepStrictEqual(runJavaScript(`
    for (const [p, names] of [[id(Map.prototype), "clear delete entries forEach get has keys set values"], [id(Set.prototype), "add clear delete entries forEach has keys values"], [id(WeakMap.prototype), "delete get has set"], [id(WeakSet.prototype), "add delete has"]]) {
      const line = []; for (const n of names.split(" ")) line.push(n + p[n].length + (p[n].name === n)); console.log(line.join(" "));
      console.log(Object.prototype.toString.call(p), p.constructor.name, p.constructor.prototype === p); }
    const m = id(Map.prototype), s = id(Set.prototype); console.log(m[Symbol.iterator] === m.entries, s[Symbol.iterator] === s.values, s.keys === s.values);
    const d = Object.getOwnPropertyDescriptor(m, "get"); console.log(d.writable, d.enumerable, d.configurable);`), [
            'clear0true delete1true entries0true forEach1true get1true has1true keys0true set2true values0true',
            '[object Map] Map true',
            'add1true clear0true delete1true entries0true forEach1true has1true keys0false values0true',
            '[object Set] Set true',
            'delete1true get1true has1true set2true',
            '[object WeakMap] WeakMap true',
            'add1true delete1true has1true',
            '[object WeakSet] WeakSet true',
            'true true true',
            'true false true',
        ]));

    it('are what getPrototypeOf gives', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(Object.getPrototypeOf(id(new Map())) === Map.prototype, Object.getPrototypeOf(id(new Set())) === Set.prototype);
    console.log(Object.getPrototypeOf(id(new WeakMap())) === WeakMap.prototype, Object.getPrototypeOf(id(new WeakSet())) === WeakSet.prototype);
    console.log(Object.getPrototypeOf(new Map([[1, 2]])) === Map.prototype, Object.getPrototypeOf(id(Map.prototype)) === Object.prototype);
    console.log(Map.prototype.isPrototypeOf(id(new Map())), Map.prototype.isPrototypeOf(id(new WeakMap())), WeakMap.prototype.isPrototypeOf(id(new WeakMap())), Set.prototype.isPrototypeOf(id([])));`), [
            'true true',
            'true true',
            'true true',
            'true false true false',
        ]));

    it('work through call', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map()); Map.prototype.set.call(m, "a", 1); console.log(Map.prototype.get.call(m, "a"), Map.prototype.has.call(m, "b"), m.size);
    Map.prototype.forEach.call(m, function (v, k, all) { console.log(v, k, all === m, this.t); }, { t: 5 });
    const s = id(new Set()); Set.prototype.add.call(s, 3); console.log(Set.prototype.has.call(s, 3), Set.prototype.delete.call(s, 3), s.size);
    const w = id(new WeakMap()); const k = {}; WeakMap.prototype.set.call(w, k, 4); console.log(WeakMap.prototype.get.call(w, k));`), [
            '1 false 1',
            '1 a true 5',
            'true true 0',
            '4',
        ]));

    it('refuse another receiver', () =>
        assert.deepStrictEqual(runJavaScript(`
    const attempts = [() => Map.prototype.get.call({}, 1), () => Map.prototype.get.call(id(new Set()), 1), () => Map.prototype.get.call(id(new WeakMap()), 1), () => WeakMap.prototype.get.call(id(new Map()), 1),
      () => Set.prototype.has.call(id(new WeakSet()), 1), () => WeakSet.prototype.has.call(id(new Set()), 1), () => Set.prototype.add.call(undefined, 1), () => Map.prototype.set.call(Map.prototype, 1, 1), () => Map.prototype.forEach.call(id(new Map()), 1)];
    for (const f of attempts) { try { f(); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
        ]));

    it('have size as a getter', () =>
        assert.deepStrictEqual(runJavaScript(`
    const d = Object.getOwnPropertyDescriptor(Map.prototype, "size"); const e = Object.getOwnPropertyDescriptor(Set.prototype, "size");
    console.log(typeof d.get, d.set, d.get.name, d.get.length, d.enumerable, d.configurable); console.log(d.get.call(new Map([[1, 2]])), e.get.call(new Set([1, 2])));
    for (const f of [() => Map.prototype.size, () => d.get.call(id(new Set())), () => e.get.call(id(new WeakSet())), () => d.get.call([])]) { try { f(); console.log("none"); } catch (x) { console.log(x instanceof TypeError); } }
    console.log("size" in WeakMap.prototype);`), [
            'function undefined get size 0 false true',
            '1 2',
            'true',
            'true',
            'true',
            'true',
            'false',
        ]));

    it('lend a method the program adds', () =>
        assert.deepStrictEqual(runJavaScript(`
    Map.prototype.first = function () { for (const e of this) return e[1]; }; Set.prototype.twice = function (n) { return this.size * n; }; WeakMap.prototype.weak = function () { return true; };
    const m = id(new Map([["a", 7]])); console.log(m.first(), id(new Set([1, 2])).twice(4), id(new WeakMap()).weak(), m.weak, id(new WeakMap()).first);
    delete Map.prototype.first; try { m.first(); } catch (e) { console.log(e instanceof TypeError); }`), [
            '7 8 true undefined undefined',
            'true',
        ]));

    it('have forEach on a value held as any', () =>
        assert.deepStrictEqual(runJavaScript(`
    const m = id(new Map([["a", 1], ["b", 2]])); let t = ""; m.forEach((v, k) => { t += k + v; }); console.log(t);
    id(new Set([5, 6])).forEach(function (v, k, s) { console.log(v, k, s.size, this.x); }, { x: 1 });
    const g = id(new Map([[1, 1]])); g.forEach((v, k) => { if (k < 4) g.set(k + 1, v); }); console.log(g.size);`), [
            'a1b2',
            '5 5 2 1',
            '6 6 2 1',
            '4',
        ]));
});
