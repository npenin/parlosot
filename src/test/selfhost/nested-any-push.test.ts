import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

/** an inner array that started as `literal`, changed after it was pushed: what it holds must not depend on what it started with */
const program = (literal: string) => `
function show(list: any[]): void
{
    console.log(list.length);
    for (let i = 0; i < list.length; i++)
        console.log(i, typeof list[i], list[i]);
}
export function main(): number
{
    const g: any[][] = [];
    g.push(${literal});
    show(g[0]!);
    g[0]!.push("a");
    g[0]!.push(undefined);
    g[0]!.push({ n: 1 });
    g[0]!.push(2.5);
    g[0]!.push(true);
    g[0]![0] = "b";
    show(g[0]!);
    const x: any = g;
    console.log(x.length, x[0].length);
    for (let i = 0; i < x[0].length; i++)
        console.log(i, typeof x[0][i], x[0][i]);
    x[0][0] = 7;
    x[0].push("end");
    show(g[0]!);
    return 0;
}
`;

describe('a literal pushed onto an `any[][]`', () =>
{
    for (const [name, literal] of [['of numbers', '[1, 2]'], ['that is empty', '[]'], ['of strings', '["x", "y"]'], ['of booleans', '[true, false]'], ['of several kinds', '[1, "a", undefined]']] as const)
        it(`${name} can change to hold anything, as in Node`, () =>
        {
            const source = program(literal);
            assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
        });
});
