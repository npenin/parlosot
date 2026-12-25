/**
 * `Uint8Array` and the other typed arrays, and `ArrayBuffer`, as values: made with `new` through a variable, asked by `instanceof`, and their prototypes.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-typed-array-prototypes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('the constructors of memory as values', () =>
{
    it('are functions with what JavaScript gives them', () =>
        assert.deepStrictEqual(runJavaScript(`
    const C = Uint8Array, a = new C(3);
    a[0] = 258;
    console.log(typeof C, C.name, C.length, C.BYTES_PER_ELEMENT, a.length, a[0]);
    for (const T of [Uint8Array, Int32Array, Float64Array]) { const t = new T([1.5, -2]); console.log(T.name, t.join(), Object.prototype.toString.call(t)); }
    console.log(id(new Uint8Array(2)) instanceof Uint8Array, id(new Uint16Array(2)) instanceof Uint8Array, id([]) instanceof Uint8Array);
    console.log(id(new Uint8Array(2)).constructor === Uint8Array, id(new Float32Array(2)).constructor.name);
    report(function () { return id(Uint8Array)(3); });`), [
            'function Uint8Array 3 1 3 2',
            'Uint8Array 1,254 [object Uint8Array]', 'Int32Array 1,-2 [object Int32Array]', 'Float64Array 1.5,-2 [object Float64Array]',
            'true false false', 'true Float32Array', "true Constructor of a typed array requires 'new'",
        ]));

    it('make views over a buffer, checked', () =>
        assert.deepStrictEqual(runJavaScript(`
    const B = id(ArrayBuffer), b = new B(8), C = id(Uint16Array), v = new C(b, 2, 2);
    v[0] = 513;
    console.log(v.byteOffset, v.length, new C(b, 4).length, new Uint8Array(b).join(), id(ArrayBuffer).isView(v), id(ArrayBuffer).isView(b));
    console.log(b.byteLength, b instanceof ArrayBuffer, id({}) instanceof ArrayBuffer, b.constructor === ArrayBuffer);
    for (const args of [[1], [2, 9], [10], [-2]]) try { new C(b, args[0], args[1]); console.log("none"); } catch (e) { console.log(e instanceof RangeError, e.message); }`), [
            '2 2 2 0,0,1,2,0,0,0,0 true false', '8 true false true',
            'true start offset of Uint16Array should be a multiple of 2', 'true Invalid typed array length: 9',
            'true Start offset 10 is outside the bounds of the buffer', 'true Start offset is outside the bounds of the buffer',
        ]));

    it('have prototypes, which share one', () =>
        assert.deepStrictEqual(runJavaScript(`
    const P = Uint8Array.prototype, T = Object.getPrototypeOf(P), t = id(new Uint8Array([1, 2])), b = id(new ArrayBuffer(5));
    console.log(Object.getPrototypeOf(T) === Object.prototype, T.constructor === Object.getPrototypeOf(Uint8Array), T.constructor.name, P.constructor === Uint8Array);
    console.log(Object.keys(P).length, P.hasOwnProperty("map"), T.hasOwnProperty("map"), T.map.name, T.map.length, Object.getPrototypeOf(Int16Array.prototype) === T);
    console.log(Object.getPrototypeOf(t) === P, Object.getPrototypeOf(b) === ArrayBuffer.prototype, ArrayBuffer.prototype.slice.call(b, 1).byteLength);
    const m = t.join;
    console.log(m === P.join, m.call(t, "-"), T.join.call(id(new Int16Array([1, -2])), "+"));
    report(function () { return T.join.call([1]); });
    P.twice = function () { return this.length * 2; };
    console.log(t.twice(), id(new Uint16Array(4)).twice);
    report(function () { const A = Object.getPrototypeOf(Uint8Array); return new A(); });`), [
            'true true TypedArray true', '0 false true map 1 true', 'true true 4', 'true 1-2 1+-2', 'true this is not a typed array.', '4 undefined',
            'true Abstract class TypedArray not directly constructable',
        ]));
});
