import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('`as never`', () =>
{
    it('keeps the value, in an object literal too', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const xs: number[] = [3];
    const o = { list: xs.map(x => x + 1) as never };
    puts('' + (o.list as unknown as number[])[0]);
    return 0 as i32;
}
`).trim(), '4'));
});
