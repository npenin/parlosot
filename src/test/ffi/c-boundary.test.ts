import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from '../selfhost/run-program.js';

/** the message of the program `source`, which must not compile (or must end with an error) */
function fails(source: string): string
{
    try
    {
        runProgram(source);
    }
    catch (error)
    {
        return (error as Error).message;
    }
    assert.fail('the program should have failed');
}

describe('the C boundary: typed arrays as buffers, opaque handles, std:unsafe', () =>
{
    it('a typed array is passed where C takes a buffer', () =>
    {
        const out = runProgram(`
import { puts, write } from 'std:libc';
native function snprintf(buffer: Uint8Array, size: u64, format: cstring, ...args: any[]): i32;
export function main(): i32
{
    const text = new Uint8Array(32);
    snprintf(text, 32 as u64, "n=%d\\n", 42 as i32);
    write(1 as i32, text, 5 as u32);
    if (text[0] === (110 as u8) && text[2] === (52 as u8)) puts('read back');
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'n=42\nread back');
    });

    it('a FILE is a handle passed back to C', () =>
    {
        const out = runProgram(`
import { puts, fopen, fputs, fclose, fread, FILE } from 'std:libc';
export function main(): i32
{
    const written: FILE = fopen("handle.txt", "w");
    fputs("abc", written);
    fclose(written);
    const read = fopen("handle.txt", "r");
    const bytes = new Uint8Array(8);
    fread(bytes, 1 as u32, 8 as u32, read);
    fclose(read);
    if (bytes[0] === (97 as u8) && bytes[2] === (99 as u8) && bytes[3] === (0 as u8)) puts('handle');
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'handle');
    });

    it('a callback reads what C points at through a view of the length it states (std:unsafe)', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
import { Pointer, slice } from 'std:unsafe';
native function qsort(base: Uint8Array, count: u64, size: u64, order: ptr): void;
native function compare(a: Pointer, b: Pointer): i32
{
    const x = slice(Uint8Array, a, 1);
    const y = slice(Uint8Array, b, 1);
    if (x[0] < y[0])
        return (0 as i32) - (1 as i32);
    return 1 as i32;
}
export function main(): i32
{
    const bytes = new Uint8Array(3);
    bytes[0] = 99 as u8;
    bytes[1] = 97 as u8;
    bytes[2] = 98 as u8;
    qsort(bytes, 3 as u64, 1 as u64, compare);
    if (bytes[0] === (97 as u8) && bytes[1] === (98 as u8) && bytes[2] === (99 as u8)) puts('sorted');
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'sorted');
    });

    it('a Pointer is neither indexed nor offset', () =>
    {
        const output = fails(`
import { Pointer } from 'std:unsafe';
native function peek(a: Pointer): i32 { return a[0] as i32; }
export function main(): i32 { return 0 as i32; }
`);
        assert.match(output, /a Pointer is read through a view: slice/);
    });

    for (const name of ['malloc', 'calloc', 'realloc', 'free', 'memcpy', 'strcpy', 'strcat', 'gets'])
        it(`${name} is not imported by ordinary code`, () =>
        {
            const output = fails(`
import { ${name} } from 'std:libc';
export function main(): i32 { return 0 as i32; }
`);
            assert.match(output, new RegExp(`'${name}' reaches raw memory`));
        });
});
