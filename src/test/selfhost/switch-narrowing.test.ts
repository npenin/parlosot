/**
 * What `switch (x.kind)` says of `x` in the body of a case.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/switch-narrowing.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const types = `
interface A { kind: 'a'; name: string; parts: string; }
interface B { kind: 'b'; name: string; size: number; parts: string; }
interface U { kind: 'u'; members: number[]; }
interface N { kind: 'n'; members: Map<string, number>; }
type T = A | B | U | N;
`;

describe('a switch over the kind of a value', () =>
{
    it('narrows a value that may be absent', () =>
    {
        assert.strictEqual(runProgram(`${types}
function big(type: T | undefined): boolean
{
    switch (type?.kind)
    {
        case 'a':
        case 'n':
            return false;
        case 'u':
            return type.members.some(x => x > 2);
        default:
            return false;
    }
}
export function main(): i32
{
    console.log(big({ kind: 'u', members: [1, 3] }), big({ kind: 'u', members: [1] }), big(undefined), big({ kind: 'a', name: "x", parts: "" }));
    return 0 as i32;
}
`), 'true false false false\n');
    });

    for (const [title, subject] of [['', 'type.kind'], [' of one that may be absent', 'type?.kind']])
        it(`narrows to each of the kinds that share a body${title}`, () =>
        {
            assert.strictEqual(runProgram(`${types}
function describe(type: ${subject === 'type.kind' ? 'T' : 'T | undefined'}): string
{
    switch (${subject})
    {
        case 'a':
        case 'b':
            return type.kind === 'a' ? "a " + type.name : "b " + type.name + type.size;
        case 'u':
        case 'n':
            return type.kind === 'n' ? "n" + type.members.size : "u" + type.members.length;
    }
    return "none";
}
export function main(): i32
{
    console.log(describe({ kind: 'a', name: "x", parts: "" }), describe({ kind: 'b', name: "y", size: 2, parts: "" }));
    console.log(describe({ kind: 'u', members: [1, 3] }), describe({ kind: 'n', members: new Map<string, number>() }));
    return 0 as i32;
}
`), 'a x b y2\nu2 n0\n');
        });
});
