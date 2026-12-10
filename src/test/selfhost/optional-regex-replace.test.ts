import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// 13b bug 1: `x?.replace(/re/, y)` with `x` absent called the RegExp runtime with a null string
describe('optional call of a string method with a regex', () =>
{
    it('is absent when the receiver is absent, and works when it is present', () =>
    {
        const out = runProgram(`
function g(x?: string): string
{
    const r = x?.replace(/re/, "y");
    return r === undefined ? "undef" : r;
}
export function main(): i32
{
    console.log(g());
    console.log(g("are"));
    return 0 as i32;
}
`);
        assert.equal(out, 'undef\nay\n');
    });
});
