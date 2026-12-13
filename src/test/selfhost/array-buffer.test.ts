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

describe('ArrayBuffer and typed arrays as views over one (ECMAScript)', () =>
{
    it('a typed array made with a length has a buffer of its own, of length * element size bytes', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const words = new Uint32Array(4);
    if (words.buffer.byteLength === (16 as u32) && words.byteOffset === (0 as u32) && words.byteLength === (16 as u32)) puts('own buffer');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'own buffer');
    });

    it('views over one buffer share its bytes, each at its offset and of its type', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const buffer = new ArrayBuffer(16);
    const words = new TypedArray<u32>(buffer);
    const bytes = new Uint8Array(buffer, 4, 4);
    words[1] = 258 as u32;
    if (bytes[0] === (2 as u8) && bytes[1] === (1 as u8) && bytes.length === (4 as u32) && bytes.byteOffset === (4 as u32)) puts('shared');
    bytes[3] = 1 as u8;
    if (words[1] === (16777474 as u32)) puts('written through');
    if (words.length === (4 as u32) && bytes.buffer === buffer) puts('same buffer');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'shared\nwritten through\nsame buffer');
    });

    it('subarray is a view on the same buffer; slice copies into a new one', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u32[] = [1, 2, 3, 4];
    const middle = a.subarray(1, 3);
    const copy = a.slice(1, 3);
    middle[0] = 20 as u32;
    if (a[1] === (20 as u32) && copy[0] === (2 as u32)) puts('view and copy');
    if (middle.buffer === a.buffer && middle.byteOffset === (4 as u32) && copy.buffer !== a.buffer) puts('buffers');
    const buffer = new ArrayBuffer(8);
    new Uint8Array(buffer)[5] = 7 as u8;
    const tail = buffer.slice(4);
    if (tail.byteLength === (4 as u32) && new Uint8Array(tail)[1] === (7 as u8)) puts('buffer slice');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'view and copy\nbuffers\nbuffer slice');
    });

    for (const [what, made, message] of [
        ['an offset that is not a multiple of the element size', 'new Uint32Array(new ArrayBuffer(16), 2)', /start offset of Uint32Array should be a multiple of 4|RangeError/],
        ['a view that does not fit in its buffer', 'new Uint32Array(new ArrayBuffer(16), 8, 3)', /RangeError|out of range/],
    ] as const)
        it(`${what} ends the program with a RangeError`, () =>
        {
            const output = ends(`
import { puts } from 'std:libc';
export function main(): i32
{
    const view = ${made};
    puts('after');
    return 0 as i32;
}
`);
            assert.match(output, message);
            assert.doesNotMatch(output, /after/);
        });
});
