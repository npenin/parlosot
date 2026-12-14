import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('Error.stack natively', () =>
{
    it('is absent, so the message is used instead, and can be set', () =>
    {
        const out = runProgram(`class Oops extends Error { }
export function main(): i32
{
    try
    {
        throw new Oops('boom');
    }
    catch (e)
    {
        console.log(e instanceof Error ? (e.stack ?? e.message) : String(e));
    }
    const made = new Error('x');
    console.log(made.stack === undefined, Object.keys(made).includes('stack'));
    made.stack = 'here';
    console.log(made.stack);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'boom\ntrue false\nhere');
    });
});

describe('Error.cause natively', () =>
{
    it('is what the options give, and absent otherwise', () =>
    {
        const out = runProgram(`class Oops extends Error { }
export function main(): i32
{
    const inner = new Error('inner');
    const outer = new Oops('outer', { cause: inner });
    console.log((outer.cause as Error).message, new Error('t', { cause: 1 }).cause);
    console.log(inner.cause === undefined, 'cause' in inner);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'inner 1\ntrue false');
    });
});
