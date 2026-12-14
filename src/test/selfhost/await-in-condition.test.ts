import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('await in the operand that is always evaluated, natively', () =>
{
    it('works in the condition of ?: and on the left of &&, || and ??', () =>
    {
        const out = runProgram(`async function value(n: number): Promise<number>
{
    return n;
}
async function run(): Promise<void>
{
    console.log(await value(1) ? 'yes' : 'no', (await value(0)) ? 'yes' : 'no');
    console.log(await value(0) || 2, await value(3) && 4, await value(5) ?? 6);
}
export function main(): i32
{
    run();
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'yes no\n2 4 5');
    });
});
