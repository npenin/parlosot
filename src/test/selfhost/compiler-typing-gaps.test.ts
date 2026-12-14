import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('typing gaps the compiler\'s own source ran into', () =>
{
    it('types what a function of a node: module returns, though its class is not imported', () =>
    {
        const out = runProgram(`import { createHash } from 'node:crypto';
export function main(): i32
{
    const hash = createHash('sha256');
    console.log(hash.digest('hex') + '.o');
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855.o');
    });

    it('spreads `?? []` and tells values apart with Object.is', () =>
    {
        const out = runProgram(`function flags(n: string): string[] | undefined { return n.length > 1 ? [n] : undefined; }
function same(value: unknown): boolean { return Object.is(value, -0); }
export function main(): i32
{
    console.log(['t', ...(flags('--c') ?? []), ...(flags('') ?? [])].join(','));
    console.log(same(-0), same(0), same('0'), Object.is(0 / 0, 0 / 0), Object.is('a', 'a'));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 't,--c\ntrue false false true true');
    });
});
