/**
 * A property name computed at run time is copied once per text while it stays in a bounded table (`JSObject.keyCopy`), and the lookup caches
 * remember that copy by its address: entries that left the table must not give their address to another name.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/key-copy.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('property names computed at run time', () =>
{
    it('are read right after far more names than the table holds, and after collections', () =>
    {
        // 200000 names that are not there, each asked of a small object (the answer is remembered by the name's address), then allocations
        // enough to make the collector run, several times over
        const output = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const small: Record<string, string> = { a0: 'v0', a1: 'v1', a2: 'v2', a3: 'v3' };
    let wrong = 0;
    let big = 'abcdefgh';
    for (let i = 0; i < 8; i++) big = big + big;
    for (let round = 0; round < 4; round++)
    {
        for (let i = 0; i < 50000; i++)
        {
            const missing = 'x' + round + '_' + i;
            if (small[missing] !== undefined) wrong++;
            const present = 'a' + (i % 4);
            if (small[present] !== 'v' + (i % 4)) wrong++;
            // (2 kB each: some 400 MB in all, past the 256 MB the collector starts with)
            const filler = big + missing;
            if (filler.length === 0) wrong++;
        }
    }
    puts('' + wrong);
    return 0 as i32;
}
`);
        assert.strictEqual(output.trim(), '0');
    });

    it('keep the values written under them, and are told apart by their whole text', () =>
    {
        const output = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const record: Record<string, string> = {};
    for (let i = 0; i < 10000; i++) record['k' + i] = 'v' + i;
    let wrong = 0;
    for (let i = 9999; i >= 0; i--) if (record['k' + i] !== 'v' + i) wrong++;
    puts('' + wrong);
    const short: Record<string, string> = {};
    const name = 'n';
    short[name] = 'one';
    short[name + name] = 'two';
    short[''] = 'none';
    puts(short['n'] + ' ' + short['nn'] + ' ' + short[''] + ' ' + short[name]);
    puts(Object.keys(short).join(','));
    return 0 as i32;
}
`);
        assert.strictEqual(output.trim(), '0\none two none one\nn,nn,');
    });
});
