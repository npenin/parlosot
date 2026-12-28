import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('functions of plain JavaScript held by a variable', () =>
{
    it('can call themselves, directly and through each other', () =>
    {
        const out = runProgram(`const count = n => n > 0 ? count(n - 1) + 1 : 0;
const even = n => n === 0 ? true : odd(n - 1);
const odd = function (n) { return n === 0 ? false : even(n - 1); };
function inside(n)
{
    const down = n => n > 0 ? down(n - 1) + 1 : 0;
    const first = n => n === 0 ? 'first' : second(n - 1);
    const second = n => n === 0 ? 'second' : first(n - 1);
    return down(n) + first(n);
}
console.log(count(3), even(7), odd(7), inside(3));
`, {}, 'main.js');
        assert.equal(out.trim(), '3 false true 3second');
    });
});
