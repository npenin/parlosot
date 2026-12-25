/**
 * A typed array held as `any`: its elements, its properties and its methods (typed-array-members.tsn).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-typed-array.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

function prints(name: string, body: string, expected: string[]): void
{
    it(name, () => assert.deepStrictEqual(runJavaScript(body), expected));
}

describe('a typed array held as any', () =>
{
    prints('has its elements and its properties', `
    const t = id(new Uint8Array([3, 1, 2]));
    t[1] = 260; t[7] = 5; t[-1] = 5; t['2'] = 9.9;
    console.log(t[0], t[1], t['2'], t[3], t[-1], t[1.5], t.length, t.byteLength, t.byteOffset);
    console.log(1 in t, 3 in t, 'length' in t, 'nothing' in t, t.nothing, typeof t);
    const f = id(new Float64Array(2));
    f[0] = '1.5'; f[1] = undefined;
    console.log(f[0], f[1], f.byteLength, id(new Int16Array([40000]))[0], id(new Float32Array([0.5]))[0]);
    let sum = 0;
    for (const x of t) sum += x;
    console.log(sum, [...t].length);`, ['3 4 9 undefined undefined undefined 3 3 0', 'true false true false undefined object', '1.5 NaN 16 -25536 0.5', '16 3']);

    prints('shares its buffer with a view of it', `
    const t = id(new Uint16Array([1, 2, 3, 4]));
    const part = t.subarray(1, 3), copy = t.slice(-2);
    part[0] = 20; copy[0] = 30;
    console.log(t.join(), part.join(), part.byteOffset, part.length, copy.join());
    console.log(part.buffer === t.buffer, t.buffer.byteLength, new Uint8Array(part.buffer).length);`, ['1,20,3,4 20,3 2 2 30,4', 'true 8 8']);

    prints('is read by the methods of an array', `
    const t = id(new Int32Array([5, -1, 5, 8]));
    console.log(t.at(-1), t.indexOf(5), t.lastIndexOf(5), t.includes(8), t.indexOf(9), t.join('-'), String(t));
    console.log(t.find(x => x > 5), t.findIndex(x => x > 5), t.findLast(x => x === 5), t.findLastIndex(x => x === 5), t.some(x => x < 0), t.every(x => x < 0));
    console.log(t.reduce((a, b) => a + b), t.reduce((a, b) => a + b, 1), t.reduceRight((a, b) => a + '/' + b));
    const seen = [];
    t.forEach(function (x, i, whole) { seen.push(x * this.by + i, whole === t); }, { by: 2 });
    console.log(seen.join());
    console.log([...t.keys()].join(), [...t.values()].join(), [...t.entries()].join(';'));`,
        ['8 0 2 true -1 5--1-5-8 5,-1,5,8', '8 3 5 2 true false', '17 18 8/5/-1/5', '10,true,-1,true,12,true,19,true', '0,1,2,3 5,-1,5,8 0,5;1,-1;2,5;3,8']);

    prints('is changed in place, or copied', `
    const t = id(new Uint8Array([5, 1, 30, 4]));
    console.log(t.sort() === t, t.join(), t.toSorted((a, b) => b - a).join(), t.reverse().join(), t.toReversed().join(), t.with(1, 9).join(), t.join());
    console.log(t.fill(7, 1, 3).join(), t.copyWithin(0, 2).join());
    t.set([1, 2], 1); console.log(t.join());
    t.set(t.subarray(0, 3), 1); console.log(t.join());
    const m = t.map(x => x * 100), k = t.filter(x => x < 3);
    console.log(m.join(), m.length, k.join(), k.length, k.byteLength);
    console.log(id(new Float64Array([3, NaN, 0, -0, -2])).sort().map(x => 1 / x).join());`,
        ['true 1,4,5,30 30,5,4,1 30,5,4,1 1,4,5,30 30,9,4,1 30,5,4,1', '30,7,7,1 7,1,7,1', '7,1,2,1', '7,7,1,2', '188,188,100,200 4 1,2 2 2', '-0.5,-Infinity,Infinity,0.3333333333333333,NaN']);

    prints('refuses what an array refuses', `
    const t = id(new Uint8Array([1, 2]));
    report(() => t.nothing());
    report(() => t.map(3));
    report(() => t.set([1, 2, 3]));
    report(() => t.with(5, 1));
    report(() => id(new Uint8Array(0)).reduce((a, b) => a));
    report(() => t.sort(3));`, ['true nothing is not a function', 'true 3 is not a function', 'false offset is out of bounds', 'false Invalid typed array index', 'true Reduce of empty array with no initial value', 'true The comparison function must be either a function or undefined']);

    prints('is reached inside what holds it', `
    const held = id({ bytes: new Uint8Array([4, 2]) }), list = id([new Uint8Array([6])]);
    held.bytes[0]++;
    console.log(held.bytes[0], held.bytes.length, list[0][0], list[0].join());
    const m = id(new Map([['a', new Uint8Array([8, 9])]]));
    console.log(m.get('a').length, m.get('a')[1]);`, ['5 2 6 6', '2 9']);
});
