import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('the initializer of a `for`', () =>
{
    it('its several declarations, destructured or listed, are seen by the condition, the increment and the body', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    let seen = "";
    for (const [x] = [1], y = 2; x < y;) { seen = seen + x + y; break; }
    for (let [a] = [5]; a < 7; a++) seen = seen + " " + a;
    for (const { p } = { p: 3 }; ;) { seen = seen + " " + p; break; }
    for (let i = 0, j = 3; i < j; i++, j--) seen = seen + " " + i + j;
    console.log(seen);
    return 0 as i32;
}
`);
        assert.equal(out, '12 5 6 3 03 12\n');
    });
});
