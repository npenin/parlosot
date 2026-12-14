import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('an empty array beside an array in ?: natively', () =>
{
    it('takes the element type of the other branch', () =>
    {
        const out = runProgram(`type Borrowed = { owners: Set<string> };
function union(values: (Set<string> | undefined)[]): number
{
    const all = new Set<string>();
    for (const value of values)
        if (value)
            for (const item of value as Set<string>)
                all.add(item);
    return all.size;
}
function run(sources: string[] | string): void
{
    const borrowed = new Map<string, Borrowed>();
    borrowed.set('this', { owners: new Set<string>(['a']) });
    const from = typeof sources === 'string' ? [] : sources.map(source => borrowed.get(source));
    console.log(from.length, union(from.map(value => value?.owners)));
    const other = typeof sources !== 'string' ? sources.map(source => source.length) : [];
    console.log(other.map(n => n + 1).join(','));
}
export function main(): i32
{
    run(['this', 'x']);
    run('none');
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '2 1\n5,2\n0 0');
    });
});
