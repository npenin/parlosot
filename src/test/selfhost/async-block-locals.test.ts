import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('locals of blocks of an async function natively', () =>
{
    it('may share a name with different types', () =>
    {
        const out = runProgram(`async function values(): Promise<number[]> { return [1, 2]; }
async function name(): Promise<string> { return 'n'; }
async function run(flag: boolean): Promise<void>
{
    if (flag)
    {
        const result = await values();
        for (const item of result)
            console.log(item + 1);
        console.log([0].map(result => result + 1)[0]);
    }
    const result = await name();
    console.log(result.toUpperCase(), \`\${result}!\`);
    {
        const result = await values();
        console.log(result.length);
    }
    console.log(result);
}
export function main(): i32
{
    run(true);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '2\n3\n1\nN n!\n2\nn');
    });
});
