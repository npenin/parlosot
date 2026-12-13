import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';

describe('an optional read of a number field of a runtime class', () =>
{
    // the field holds a `double`, the result of `?.` is a box: the box was loaded from the field as if it were one
    it('gives the size of a Map or a Set, and undefined without one', () =>
    {
        assert.strictEqual(runProgram(`
function pick(map: Map<string, number> | undefined, set: Set<number> | undefined): void
{
    console.log(map?.size, set?.size);
    console.log(map?.size === 1, (map?.size ?? 5) + 1);
}
export function main(): i32
{
    pick(new Map<string, number>([['a', 1]]), new Set<number>([1, 2]));
    pick(undefined, undefined);
    return 0 as i32;
}
`), '1 2\ntrue 2\nundefined undefined\nfalse 6\n');
    });
});
