import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('type queries, natively', () =>
{
    it('types a variable as what a function returns', () =>
    {
        const out = runProgram(`function load(): { names: Map<string, number> }
{
    return { names: new Map<string, number>([['a', 2]]) };
}
export function main(): i32
{
    let loaded: ReturnType<typeof load>;
    try
    {
        loaded = load();
    }
    catch (error)
    {
        return 1 as i32;
    }
    for (const [name, count] of loaded.names)
        console.log(name, count + 1);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'a 3');
    });

    it('casts to the type of a member, or to what a function returns', () =>
    {
        const out = runProgram(`interface H { s: { n: number } }
function make(): unknown
{
    return { n: 4 };
}
function load(): { n: number }
{
    return { n: 1 };
}
export function main(): i32
{
    const h: H = { s: { n: 1 } };
    h.s = make() as typeof h.s;
    const other = make() as ReturnType<typeof load>;
    console.log(h.s.n + other.n);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '8');
    });
});
