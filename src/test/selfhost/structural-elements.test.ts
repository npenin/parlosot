import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

/** each program casts in one place only: what one cast installs must not help another */
const programs: [string, string][] = [
    ['a set in an `any[]`', `const list: any[] = [make()]; console.log((list[0] as Shape).has('a'), (list[0] as Shape).has('b'));`],
    ['a set in an `unknown[]`', `const list: unknown[] = [make()]; const held = list[0] as Shape; console.log(held.has('a'), held.size);`],
    ['an array, a string and a set', `const list: any[] = [[1, 2], 'abc', make()];
    console.log((list[0] as Sized).length, (list[1] as Sized).length, (list[2] as Shape).size);`],
    ['a set in an array of arrays', `const list: any[][] = [[make()]]; console.log((list[0]![0] as Shape).has('a'));`],
    ['a plain object', `const list: any[] = [{ length: 4 }]; console.log((list[0] as Sized).length);`],
    ['nothing', `const list: any[] = [undefined, null]; console.log((list[0] as Sized | undefined)?.length, (list[1] as Sized | null)?.length, (list[5] as Sized | undefined)?.length);`],
];

describe('an element cast to an object type', () =>
{
    for (const [name, body] of programs)
        it(`that is ${name} works as in Node`, () =>
        {
            const source = `
interface Shape { has(name: string): boolean; size?: number }
interface Sized { length: number }
function make(): Set<string> { return new Set<string>(['a']); }
export function main(): number
{
    ${body}
    return 0;
}
`;
            assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
        });
});
