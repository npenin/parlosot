import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// 13b bug 2: a string held as `any` had no `replace`
describe('a string held as any', () =>
{
    it('replace and replaceAll with text', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    const x: any = "hello";
    console.log(x.replace("l", "L"));
    console.log(x.replaceAll("l", "L"));
    return 0 as i32;
}
`);
        assert.equal(out, 'heLlo\nheLLo\n');
    });
});
