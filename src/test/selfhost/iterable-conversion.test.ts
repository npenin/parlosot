import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a collection passed as an `Iterable`', () =>
{
    it('is read as its values when `?:` picks it', () =>
    {
        assert.strictEqual(runProgram(`
function copy(x: Iterable<string>): number
{
    return new Set(x).size;
}

export function main(): number
{
    const set = new Set<string>();
    set.add('a');
    set.add('b');
    console.log(new Set(set.size > 0 ? set : ['x']).size);
    console.log(copy(set.size > 0 ? set : ['x']), copy(set.size > 9 ? set : ['x']), copy(set.size > 9 ? ['x'] : set));
    return 0;
}
`), '2\n2 1 2\n');
    });
});
