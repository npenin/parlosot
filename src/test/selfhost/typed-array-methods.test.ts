import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** the message of the program `source`, which must end with an error */
function ends(source: string): string
{
    try
    {
        runProgram(source);
    }
    catch (error)
    {
        return (error as Error).message;
    }
    assert.fail('the program should have ended');
}

describe('the methods of a TypedArray', () =>
{
    it('at reads from the start or, for a negative index, from the end', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u32[] = [1, 2, 3, 4, 5];
    if (a.at(0) === (1 as u32) && a.at(4) === (5 as u32)) puts('start');
    if (a.at(-1) === (5 as u32) && a.at(-5) === (1 as u32)) puts('end');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'start\nend');
    });

    it('slice copies a range (negative bounds count from the end, bounds past the end stop at it)', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u32[] = [1, 2, 3, 4, 5];
    const middle = a.slice(1, -1);
    if (middle.length === (3 as u32) && middle[0] === (2 as u32) && middle[2] === (4 as u32)) puts('middle');
    middle[0] = 20 as u32;
    if (a[1] === (2 as u32)) puts('copied');
    const all = a.slice();
    if (all.length === (5 as u32) && all[4] === (5 as u32)) puts('all');
    const tail = a.slice(-2);
    if (tail.length === (2 as u32) && tail[0] === (4 as u32)) puts('tail');
    if (a.slice(10).length === (0 as u32) && a.slice(3, 1).length === (0 as u32) && a.slice(-10, 1).length === (1 as u32)) puts('clamped');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'middle\ncopied\nall\ntail\nclamped');
    });

    it('set copies another array in, at an offset', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u8[] = [7, 8, 9];
    const b = new TypedArray<u8>(5 as u32);
    b.set(a, 2 as u32);
    if (b[0] === (0 as u8) && b[2] === (7 as u8) && b[4] === (9 as u8)) puts('offset');
    b.set(a);
    if (b[0] === (7 as u8) && b[3] === (8 as u8)) puts('start');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'offset\nstart');
    });

    it('map, forEach, indexOf, includes and reverse', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: i32[] = [3, -1, 4];
    const doubled = a.map((value, index) => value * (2 as i32));
    if (doubled.length === (3 as u32) && doubled[1] === (-2 as i32) && doubled[2] === (8 as i32) && a[2] === (4 as i32)) puts('map');
    let sum = 0 as i32;
    let last = 0;
    a.forEach((value, index) => { sum = sum + value; last = index; });
    if (sum === (6 as i32) && last === 2) puts('forEach');
    if (a.indexOf(4 as i32) === 2 && a.indexOf(9 as i32) === -1) puts('indexOf');
    if (a.includes(-1 as i32) && !a.includes(0 as i32)) puts('includes');
    const same = a.reverse();
    if (a[0] === (4 as i32) && a[2] === (3 as i32) && same[1] === (-1 as i32)) puts('reverse');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'map\nforEach\nindexOf\nincludes\nreverse');
    });

    it('subarray is a view over the same elements (bounds as slice); a view is checked against its own length', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u32[] = [1, 2, 3, 4, 5];
    const middle = a.subarray(1, -1);
    if (middle.length === (3 as u32) && middle[0] === (2 as u32) && middle[2] === (4 as u32)) puts('view');
    middle[0] = 20 as u32;
    a[3] = 40 as u32;
    if (a[1] === (20 as u32) && middle[2] === (40 as u32)) puts('shared');
    const tail = a.subarray(-2);
    if (tail.length === (2 as u32) && tail[1] === (5 as u32)) puts('tail');
    const inner = middle.subarray(1);
    if (inner.length === (2 as u32) && inner[0] === (3 as u32)) puts('view of a view');
    if (a.subarray(4, 2).length === (0 as u32)) puts('empty');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'view\nshared\ntail\nview of a view\nempty');
    });

    it('Uint8Array is TypedArray<u8>: new, indexed, the ECMAScript set, subarray', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function total(bytes: TypedArray<u8>): u32
{
    let sum = 0 as u32;
    for (let i = 0 as u32; i < bytes.length; i++)
        sum = sum + (bytes[i] as u32);
    return sum;
}
export function main(): i32
{
    const bytes = new Uint8Array(4 as u32);
    bytes[0] = 200 as u8;
    bytes.set([1, 2] as u8[], 2 as u32);
    if (total(bytes) === (203 as u32)) puts('same class');
    const tail: Uint8Array = bytes.subarray(2);
    tail[0] = 9 as u8;
    if (bytes[2] === (9 as u8) && tail.length === (2 as u32)) puts('view');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'same class\nview');
    });

    it('an instantiation expression names a class applied to its arguments; a comparison is not one', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
const Words = TypedArray<u32>;
function first(words: Words): u32 { return words[0]; }
export function main(): i32
{
    const w = new Words(2 as u32);
    w[0] = 70000 as u32;
    const literal: Words = [1, 2, 3];
    if (first(w) === (70000 as u32) && literal.length === (3 as u32)) puts('alias');
    const i = 1; const n = 3; const x = 2;
    if (i < n && x > 0) puts('comparison');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'alias\ncomparison');
    });

    it('a class body declares what indexing gives (`[index: number]: T`); a native class indexed that way follows the native array rules', () =>
    {
        const output = ends(`
native class Bytes
{
    [index: number]: u8;
    readonly length: u32 = 0 as u32;
}
class Table
{
    [key: string]: number;
}
export function main(): i32
{
    const b = new Bytes();
    const signed = 1 as i32;
    const x = b[signed];
    return 0 as i32;
}
`);
        assert.match(output, /a native array is indexed by u8, u16, u32 or number, not .*i32/);
    });

    for (const [what, access] of [
        ['at past the end', 'a.at(3)'],
        ['at before the start', 'a.at(-4)'],
        ['set past the end', 'a.set(new TypedArray<u32>(2 as u32), 2 as u32)'],
        ['an index past the end of a view', 'new TypedArray<u32>(5 as u32).subarray(1, 4)[3]'],
        ['a byte past the end of a Uint8Array', 'new Uint8Array(3 as u32)[3]'],
    ] as const)
        it(`${what} ends the program with a message`, () =>
        {
            const output = ends(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u32[] = [1, 2, 3];
    ${access};
    puts('after');
    return 0 as i32;
}
`);
            assert.match(output, /TypedArray: index -?\d+ out of range \(length 3\)/);
            assert.doesNotMatch(output, /after/);
        });
});
