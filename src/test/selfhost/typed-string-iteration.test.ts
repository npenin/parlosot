/**
 * A value typed `string` is iterated by its characters: `for..of` and `...text`, declared, inferred or a parameter.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/typed-string-iteration.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('iterating a typed string', () =>
{
    it('gives its characters', () => assert.strictEqual(runProgram(`
function dotted(text: string): string { let all = ''; for (const c of text) all += c + '.'; return all; }
function count(text: string): number { return [...text].length; }
export function main(): i32
{
    let changing = 'ab'; changing += 'c';
    for (const c of changing) { const kept: string = c; console.log(kept); }
    for (const c of 'xy') console.log(c.length);
    console.log(dotted('ab'), count('abc'), [...changing].join('-'));
    return 0 as i32;
}
`).trimEnd(), 'a\nb\nc\n1\n1\na.b. 3 a-b-c'));
});
