import { describe, it } from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import { runProgram } from './run-program.js';

describe('node:os shim', () =>
{
    it('arch, platform and tmpdir answer like Node', () =>
    {
        const out = runProgram(`
import os from 'node:os';
import { arch, platform } from 'node:os';
import { puts } from 'std:libc';
export function main(): i32
{
    puts(os.arch());
    puts(platform());
    puts(os.tmpdir());
    if (arch() === os.arch()) puts("same");
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), [os.arch(), os.platform(), os.tmpdir(), 'same'].join('\n'));
    });
});
