import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('`await` inside `switch`', () =>
{
    it('selects a case, falls through, breaks and continues the loop around it', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
async function id(n: number): Promise<number>
{
    return n;
}
async function pick(n: number): Promise<string>
{
    let log = '';
    switch (await id(n))
    {
        case 0:
            log = log + 'zero,';
        case 1:
            const one = await id(1);
            log = log + 'one' + one;
            break;
        case 2:
            return 'two';
        default:
            log = log + 'other' + await id(n);
    }
    return log;
}
async function loop(): Promise<string>
{
    let log = '';
    for (let i = 0; i < 4; i++)
    {
        switch (i)
        {
            case 1:
                await id(i);
                continue;
            case 2:
                log = log + 'b';
                break;
            default:
                log = log + await id(i);
        }
        log = log + ';';
    }
    return log;
}
async function run(): Promise<void>
{
    puts(await pick(0));
    puts(await pick(1));
    puts(await pick(2));
    puts(await pick(7));
    puts(await loop());
}
export function main(): i32
{
    run();
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'zero,one1\none1\ntwo\nother7\n0;b;3;');
    });
});
