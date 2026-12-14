import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const calls = `const values = [3, 1, 2];
const none: number[] = [];
let n = 7 as i32;
console.log(Math.min(5), Math.max(5), Math.min(), Math.max());
console.log(Math.min(NaN, 1), Math.max(1, NaN), Math.min(1, 2), Math.max(1, 2), Math.max(n, 2), Math.min(n, 2.5));
console.log(Math.min(...values), Math.max(...values), Math.min(...none), Math.max(9, ...values), Math.min(4, 2, 8));`;

describe('Math.min and Math.max natively', () =>
{
    it('take any number of values, as in JavaScript', () =>
    {
        const out = runProgram(`export function main(): i32
{
    ${calls}
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '5 5 Infinity -Infinity\nNaN NaN 1 2 7 2.5\n1 3 Infinity 9 2');
    });
});
