import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('`Buffer` in a native program', () =>
{
    it('gives the UTF-8 length of a string, without an import', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const count = Buffer.byteLength('héllo', 'utf8') + 1;
    puts('n=' + count);
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'n=7');
    });
});
