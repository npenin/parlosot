import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a top-level const arrow', () =>
{
    it('can be called by a function written above it, and by itself', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
function use(n: number): boolean { return down(n) && zero(0); }
const zero = (n: number): boolean => n === 0;
const down = (n: number): boolean => n === 0 || down(n - 1);
export function main(): i32
{
    if (use(3))
        puts("yes");
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'yes');
    });
});
