import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { runProgram } from './run-program.js';

describe('a module per platform', () =>
{
    it('imports `-darwin.tsn` or `-linux.tsn` when there is no plain file', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
import { system } from './names.js';
export function main(): i32
{
    puts(system());
    return 0 as i32;
}
`, {
            'names-darwin.tsn': `export function system(): string { return 'darwin'; }`,
            'names-linux.tsn': `export function system(): string { return 'linux'; }`,
        });
        assert.equal(out.trim(), os.platform());
    });
});
