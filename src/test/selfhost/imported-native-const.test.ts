/**
 * A constant of a native type (`export const ONE: u32`) used in another module as an operand: it has the type it was declared with (`x + ONE`
 * used to fail with "Failed to find overload", the import being seen as a reference to the module).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/imported-native-const.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const constants = `
export const ONE: u32 = 1 as u32;
export const TWO: number = 2;
export const BIG: u64 = 4294967296 as u64;
`;

describe('an imported constant of a native type', () =>
{
    it('is an operand, on either side, an argument and a value', () =>
    {
        assert.strictEqual(runProgram(`
import { printf } from 'std:libc';
import { ONE, TWO, BIG } from './constants.js';
function same(value: u32): u32 { return value; }
export function main(): i32
{
    const x: u32 = 5 as u32;
    const y = ONE;
    let n = x + ONE;
    n = n * ONE + y;
    n = n + same(ONE);
    printf("%u %u %u %.0f %llu\\n", ONE + x, n, x > ONE ? ONE : x, 5 + TWO, BIG + (1 as u64));
    return 0 as i32;
}
`, { 'constants.tsn': constants }).trim(), '6 8 1 7 4294967297');
    });
});
