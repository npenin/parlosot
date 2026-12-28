/**
 * The labels of a tuple type (`[name: string, value: number]`) say nothing about the values: the type is the tuple without them.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/labelled-tuples.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const program = (above: string, body: string) => `
${above}
export function main(): number
{
${body}
    return 0;
}
`;

const asInNode = (source: string) => assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());

describe('a tuple type with labels', () =>
{
    it('is the tuple without them, in an alias, an array, a parameter and a variable', () => asInNode(program(`
type Pair = [name: string, value: number];
type Pairs = [name: string, value: number][];
type Fixed = readonly [name: string, value: number][];
function total(pairs: [name: string, value: number][]): number { let n = 0; for (const [, value] of pairs) n += value; return n; }`, `
    const p: [name: string, value: number] = ['a', 1];
    const aliased: Pair[] = [['a', 1]];
    console.log(p[0], p[1], aliased[0][0], aliased[0][1]);
    const all: Pairs = [['a', 1], ['b', 2]];
    for (const [name, value] of all) console.log(name, value);
    const fixed: Fixed = [['c', 3]];
    console.log(fixed[0][0], total([['x', 4], ['y', 5]]));
    const written: [key: string, held: boolean][] = [['k', true]];
    console.log(written[0][0], written[0][1]);`)));

    it('may be spaced, commented, nested, and mixed with elements that have none', () => asInNode(program(`
type Spaced = [ name : string , /* how many */ count /* of them */: number, ];
type Nested = [outer: [inner: string, depth: number], type: string];
type Mixed = [string, count: number];`, `
    const s: Spaced[] = [['a', 1]];
    const n: Nested = [['b', 2], 'c'];
    const m: Mixed[] = [['d', 3]];
    console.log(s[0][0], s[0][1], n[0][0], n[0][1], n[1], m[0][0], m[0][1]);`)));

    it('leaves array literals and ternaries inside them alone', () => asInNode(program('', `
    const yes = Date.now() > 0;
    const a = 1, b = 2;
    console.log([yes ? a : b, yes ? b : a].join());`)));
});
