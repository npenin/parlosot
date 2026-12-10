import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// 13b bug 4: a boolean next to a number in a literal was converted to a double
describe('boolean next to a number in an array literal', () =>
{
    it('stays a boolean in a pair and in a mixed array', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    const b: (number | boolean)[] = [2, true];
    console.log(b);
    const p: [number, boolean][] = [[2, true]];
    console.log(p);
    console.log(new Map<number, boolean>(p).get(2));
    return 0 as i32;
}
`);
        assert.equal(out, '[ 2, true ]\n[ [ 2, true ] ]\ntrue\n');
    });
});
