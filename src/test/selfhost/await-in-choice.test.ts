import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('await in an operand that only runs sometimes, natively', () =>
{
    it('works in the branches of ?: and on the right of &&, || and ??, and runs only the chosen one', () =>
    {
        const out = runProgram(`async function value(n: number): Promise<number>
{
    console.log('run', n);
    return n;
}
async function text(s: string): Promise<string>
{
    return s;
}
async function say(s: string): Promise<void>
{
    console.log(s);
}
async function absent(given: number | undefined): Promise<number>
{
    return given ?? await value(30);
}
async function pick(first: boolean, missing: string | undefined): Promise<string>
{
    const chosen = first ? await text('yes') : await text('no');
    const fallback = missing ?? await text('fallback');
    return chosen + ' ' + fallback;
}
function given(n: number): boolean
{
    return n > 0;
}
async function run(): Promise<void>
{
    console.log(true ? await value(1) : await value(2));
    console.log(false ? await value(3) : 4);
    console.log(0 || await value(5));
    console.log(6 || await value(7));
    console.log(0 && await value(8));
    console.log(1 && await value(9));
    console.log(await pick(true, undefined));
    console.log(await pick(false, ''));
    given(1) ? await say('then') : await say('else');
    console.log(await absent(undefined), await absent(0));
    let count = 0;
    while (count < 2 && await value(10 + count) > 0)
        count++;
    console.log(count, (await value(20)) > 0 ? (await value(21)) > 0 ? await value(22) : 0 : 0);
}
export function main(): i32
{
    run();
    return 0 as i32;
}
`);
        assert.equal(out.trim(), [
            'run 1', '1', '4', 'run 5', '5', '6', '0', 'run 9', '9', 'yes fallback', 'no ',
            'then', 'run 30', '30 0', 'run 10', 'run 11', 'run 20', 'run 21', 'run 22', '2 22',
        ].join('\n'));
    });
});
