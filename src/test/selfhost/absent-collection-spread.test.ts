import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a collection that may be absent, `?? []`, natively', () =>
{
    it('is walked when it is there, and empty when it is not', () =>
    {
        const out = runProgram(`type Table = Map<string, number>;
function count(table: { modules?: Table, names?: Set<string> }): string
{
    const big = [...table.modules ?? []].filter(([, n]) => n > 1);
    let names = 0;
    for (const name of table.names ?? [])
        names++;
    return big.length + ' ' + [...table.modules ?? []].length + ' ' + names;
}
export function main(): i32
{
    console.log(count({ modules: new Map<string, number>([['a', 1], ['b', 2]]), names: new Set<string>(['x']) }));
    console.log(count({}));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '1 2 1\n0 0 0');
    });
});
