import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('(n).toString(radix)', () =>
{
    it('writes a number in another base as JavaScript does', () =>
    {
        const numbers = [0, 255, -255, 4294967296, 18446744073709551616, 1e100, 0.5, 0.1, -1234.5678, 1e-7, 0.9999999999999999];
        const radices = [2, 3, 10, 16, 36];
        const out = runProgram(`import { puts } from 'std:libc';
export function main(): i32
{
    const numbers: number[] = [${numbers.join(', ')}];
    const radices: number[] = [${radices.join(', ')}];
    for (let i = 0; i < numbers.length; i++)
        for (let j = 0; j < radices.length; j++)
            puts(numbers[i].toString(radices[j]));
    const word: u32 = 4000000000 as u32;
    puts(word.toString(16));
    puts([1, 171].map(byte => byte.toString(16).toUpperCase()).join(','));
    return 0 as i32;
}
`);
        const expected = numbers.flatMap(value => radices.map(radix => value.toString(radix)));
        assert.equal(out, [...expected, 'ee6b2800', '1,AB', ''].join('\n'));
    });
});
