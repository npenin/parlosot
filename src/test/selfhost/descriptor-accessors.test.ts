/**
 * The getter and the setter a property descriptor gives: the functions of the program, with their `this`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/descriptor-accessors.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('the accessors of a descriptor', () =>
{
    it('are the functions given to defineProperty, the same at each read', () =>
        assert.deepStrictEqual(runJavaScript(`
    const get = function () { return this.v; }; const set = function (x) { this.v = x; };
    const o = id({}); o.v = 1; Object.defineProperty(o, "a", { get: get, set: set, configurable: true });
    const d = Object.getOwnPropertyDescriptor(o, "a");
    console.log(d.get === get, d.set === set, Object.getOwnPropertyDescriptor(o, "a").get === d.get);
    const other = id({}); other.v = 5; console.log(d.get.call(other)); d.set.call(other, 7); console.log(other.v, o.v, o.a);
    Object.defineProperty(o, "a", { set: undefined }); const e = Object.getOwnPropertyDescriptor(o, "a"); console.log(e.get === get, e.set);`), [
            'true true true',
            '5',
            '7 1 1',
            'true undefined',
        ]));

    it('keep their this in an object literal', () =>
        assert.deepStrictEqual(runJavaScript(`
    const o = id({ v: 2, get a() { return this.v; }, set a(x) { this.v = x * 2; } }); const d = Object.getOwnPropertyDescriptor(o, "a");
    const other = id({}); other.v = 9; console.log(d.get.call(other), d.get === Object.getOwnPropertyDescriptor(o, "a").get);
    d.set.call(other, 4); console.log(other.v, o.v); o.a = 3; console.log(o.a);`), [
            '9 true',
            '8 2',
            '6',
        ]));

    it('move to another object with the whole descriptor', () =>
        assert.deepStrictEqual(runJavaScript(`
    const from = id({}); from.v = 1; Object.defineProperty(from, "a", { get: function () { return this.v; }, enumerable: true });
    const to = id({}); to.v = 2; Object.defineProperty(to, "a", Object.getOwnPropertyDescriptor(from, "a")); console.log(to.a, from.a);
    const literal = id({ v: 3, get a() { return this.v; } }); const copy = id({}); copy.v = 4; Object.defineProperty(copy, "a", Object.getOwnPropertyDescriptor(literal, "a")); console.log(copy.a, literal.a);`), [
            '2 1',
            '4 3',
        ]));

    it('may be given again where the property cannot change', () =>
        assert.deepStrictEqual(runJavaScript(`
    const get = function () { return 1; }; const o = id({}); Object.defineProperty(o, "a", { get: get });
    Object.defineProperty(o, "a", { get: get }); console.log(o.a);
    for (const change of [{ get: function () { return 2; } }, { set: function (x) { } }]) { try { Object.defineProperty(o, "a", change); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            '1',
            'true',
            'true',
        ]));

    it('take the value they are read on, on an array too', () =>
        assert.deepStrictEqual(runJavaScript(`
    const a = id([1, 2]); Object.defineProperty(a, "last", { get: function () { return this[this.length - 1]; }, set: function (x) { this[0] = x; } });
    a.last = 8; console.log(a.last, a[0], a.length); console.log(Object.getOwnPropertyDescriptor(a, "last").get.call(id([5])));`), [
            '2 8 2',
            '5',
        ]));
});
