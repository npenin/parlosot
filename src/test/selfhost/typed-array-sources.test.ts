/**
 * `new Uint8Array(x)` where `x` is no length and no buffer: a typed array of its own that holds the elements of `x`, converted.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/typed-array-sources.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('a typed array made from values', () =>
{
    it('takes the numbers of an array, typed', () =>
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const list = [7, 8, 9];
    const a = new Uint8Array([250, 5]), b = new Uint16Array(list), c = new Float64Array([1.5, -2.25]), d = new Float32Array([0.5]), e = new Int32Array([-1, 2.9]), none = new Uint8Array([]);
    console.log(a.length, a[0], a[1], b.length, b.join(), c.join(), d.join(), e.join(), none.length);
    list[0] = 1;
    a[0] = 251;
    console.log(b[0], a[0], a.byteLength, b.byteLength, c.buffer.byteLength);
    return 0 as i32;
}
`), '2 250 5 3 7,8,9 1.5,-2.25 0.5 -1,2 0\n7 251 2 6 16\n'));

    it('copies a typed array, of the same element type or of another one', () =>
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const bytes = new Uint8Array([1, 2, 255]), natives: i32[] = [300, -1];
    const same = new Uint8Array(bytes), wide = new Uint16Array(bytes), signed = new Int16Array(natives), part = new Float64Array(bytes.subarray(1));
    bytes[0] = 9;
    console.log(same.join(), wide.join(), signed.join(), part.join(), wide.byteLength);
    console.log(new Uint8Array(natives).join());
    return 0 as i32;
}
`), '1,2,255 1,2,255 300,-1 2,255 6\n44,255\n'));

    it('takes what a set, a map and a generator give', () =>
        assert.strictEqual(runProgram(`
function* counting(): Generator<number> { yield 3; yield 4; }
export function main(): i32
{
    const m = new Map<string, number>([["a", 6], ["b", 7]]);
    console.log(new Uint8Array(new Set<number>([1, 2, 1])).join(), new Int16Array(counting()).join(), new Uint8Array(m.values()).join());
    return 0 as i32;
}
`), '1,2 3,4 6,7\n'));

    it('still takes a length and a buffer, also where only the value says which', () =>
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const buffer = new ArrayBuffer(8), whole = new Uint32Array(buffer), part = new Uint8Array(buffer, 2, 3);
    part[0] = 1;
    console.log(whole.length, whole[0], part.length, new Uint8Array(3).join(), new Uint8Array().length);
    const count: any = 2, held: any = buffer, list: any = [1, 2, 3], view: any = whole;
    const shared = new Uint8Array(held), some = new Uint8Array(held, 4, 2), copy = new Uint32Array(view);
    shared[0] = 5;
    whole[1] = 7;
    console.log(new Uint16Array(count).join(), shared.length, whole[0], some.join(), new Float32Array(list).join(), copy.join());
    return 0 as i32;
}
`), '2 65536 3 0,0,0 0\n0,0 8 65541 7,0 1,2,3 65536,0\n'));

    it('converts each value as JavaScript does', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(new Uint8Array([256, 257.9, -1, NaN, Infinity, -Infinity, '12', true, null, undefined, 'x']).join());
    console.log(new Int16Array([32768, -32769, 1e10]).join(), new Uint32Array([-1, 4294967297]).join(), new Int32Array([2147483648, -1e12]).join());
    console.log(new Float64Array(['1.5', undefined, Infinity]).join(), new Int16Array(id([1, 70000])).join());
    console.log(new Uint8Array({ length: 3, 0: 4, 2: 6 }).join(), new Uint8Array({}).length, new Uint8Array(null).length, new Uint8Array(undefined).length, new Uint8Array('3').length);
    console.log(new Uint8Array({ *[Symbol.iterator]() { yield 8; yield 9; } }).join());`), ['0,1,255,0,0,0,12,1,0,0,0', '-32768,32767,-7168 4294967295,1 -2147483648,727379968', '1.5,NaN,Infinity 1,4464', '4,0,6 0 0 0 3', '8,9']));

    it('refuses a length that is none', () =>
        assert.deepStrictEqual(runJavaScript(`
    for (const x of [-1, id(-5)]) try { console.log(new Uint8Array(id(x)).length); } catch (e) { console.log(e instanceof RangeError, e.message); }`),
        ['true Invalid typed array length: -1', 'true Invalid typed array length: -5']));
});
