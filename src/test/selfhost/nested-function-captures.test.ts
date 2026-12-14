import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a function declared inside a function', () =>
{
    it('reads the variables declared before it', () =>
    {
        const out = runProgram(`export function main(): i32
{
    const base = 'x';
    function f(s: string): string { return base + s; }
    console.log(f('y'));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'xy');
    });

    it('shares a variable with the function it was returned from', () =>
    {
        const out = runProgram(`function make(): () => number
{
    let n = 0;
    function inc(): number { n++; return n; }
    return inc;
}
export function main(): i32
{
    const count = make();
    count();
    console.log(count());
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '2');
    });

    it('recurses over captured collections, itself and a sibling', () =>
    {
        const out = runProgram(`export function main(): i32
{
    const seen = new Set<string>();
    const order: string[] = [];
    const edges = new Map<string, string[]>([['a', ['b']], ['b', ['a']]]);
    function visit(name: string): void
    {
        if (seen.has(name))
            return;
        seen.add(name);
        follow(name);
        order.push(name);
    }
    function follow(name: string): void
    {
        for (const next of edges.get(name) ?? [])
            visit(next);
    }
    visit('a');
    console.log(order.join(','));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'b,a');
    });

    it('can still be called above where it is written', () =>
    {
        const out = runProgram(`export function main(): i32
{
    const word = 'late';
    console.log(say());
    function say(): string { return word; }
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'late');
    });

    it('calls itself when its parameters are typed by their defaults', () =>
    {
        const out = runProgram(`export function main(): i32
{
    const lines: string[] = [];
    function render(n: number, indent = '  ', seen = new Set<number>()): void
    {
        seen.add(n);
        lines.push(indent + seen.size);
        if (n > 0)
            render(n - 1, indent + ' ', seen);
    }
    render(2);
    console.log(lines.join('|'));
    return 0 as i32;
}
`);
        assert.equal(out, '  1|   2|    3\n');
    });
});
