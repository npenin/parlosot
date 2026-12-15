/**
 * `'text' + value` where `value` is `any` is a string (the result of `+` with a string operand always is): passing it to a function that takes a
 * string must give the text, not an empty line. `console.log` of the same value, and `String(...)`, already did.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/string-plus-any.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a string plus an `any`', () =>
{
    it('is a string where a string is expected (`puts`)', () =>
    {
        const output = runProgram(`'use native';
import { puts } from 'std:libc';
export function main(): i32
{
    const o: any = { alpha: 1, beta: 'x' };
    const key = 'al' + 'pha';
    puts('a:' + o[key]);
    puts('b:' + o.alpha);
    puts('c:' + o.beta);
    return 0 as i32;
}
`);
        assert.strictEqual(output.trim(), 'a:1\nb:1\nc:x');
    });
});
