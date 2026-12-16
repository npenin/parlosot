import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a native class used as a value', () =>
{
    it('is a compile error that says so, not broken IR', () =>
    {
        assert.throws(() => runProgram(`
native class N { x: i32 = 1; }
function take(value: any): void { }
export function main(): i32
{
    take(N);
    return 0 as i32;
}
`), /'N' is a native class: it exists only at compile time/);
    });
});
