import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('`async` functions that are not at the top level of a module', () =>
{
    it('runs nested async arrows and functions, with what they capture', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
async function twice(n: number): Promise<number>
{
    return n * 2;
}
async function main_(): Promise<void>
{
    let total = 0;
    const base = 1;
    const add = async (n: number): Promise<number> =>
    {
        const doubled = await twice(n);
        total = total + doubled;
        return doubled + base;
    };
    const first = await add(2);
    const second = await add(5);
    puts('a=' + first + ',' + second + ',' + total);
    const inferred = async (s: string) => await twice(s.length);
    const length = await inferred('abc');
    puts('b=' + (length + 1));
    async function inner(k: number): Promise<string>
    {
        await twice(k);
        return 'k' + k;
    }
    puts(await inner(7));
    await [1, 2].map(async (n) => { puts('m' + await twice(n)); });
}
class Counter
{
    count = 10;
    async run(): Promise<number>
    {
        const step = async () => { this.count += await twice(1); };
        await step();
        await step();
        return this.count;
    }
}
async function report(): Promise<void>
{
    await main_();
    const counted: number = await new Counter().run();
    puts('c=' + counted);
}
export function main(): i32
{
    report();
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'a=5,11,14\nb=7\nk7\nm2\nm4\nc=14');
    });
});
