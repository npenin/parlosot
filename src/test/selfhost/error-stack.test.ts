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
