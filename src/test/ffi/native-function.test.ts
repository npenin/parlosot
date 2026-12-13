import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from '../selfhost/run-program.js';

describe('native function', () =>
{
    it('calls a C function declared without a body', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
native function abs(n: i32): i32;
export function main(): i32
{
    if (abs((0 as i32) - (7 as i32)) == (7 as i32))
        puts("ok");
    return 0 as i32;
}`);
        assert.equal(out.trim(), 'ok');
    });

    it('is exported to and called from another module, with C varargs', () =>
    {
        const out = runProgram(`import { show } from './c';
export function main(): i32
{
    show();
    return 0 as i32;
}`, {
            'c.tsn': `import { puts } from 'std:libc';
export native function snprintf(buffer: Uint8Array, size: u64, format: cstring, ...args: any[]): i32;
export function show(): void
{
    const buffer = new Uint8Array(32);
    snprintf(buffer, 32 as u64, "n=%d", 42 as i32);
    puts(buffer);
}`,
        });
        assert.equal(out.trim(), 'n=42');
    });
});
