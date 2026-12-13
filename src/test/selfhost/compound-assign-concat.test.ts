import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// 13b bug 3: a string concatenation inside the right operand of `+=` left the `ECMAScriptString` receiver untyped
describe('compound assignment with a concatenation on the right', () =>
{
    it('sum += map.get("n" + i)! in a loop', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    const map = new Map<string, number>();
    map.set('n0', 2); map.set('n1', 3);
    let sum = 0;
    for (let i = 0; i < 2; i++) { sum += map.get('n' + i)!; }
    console.log(sum);
    return 0 as i32;
}
`);
        assert.equal(out, '5\n');
    });
});
