/**
 * `[...path, index]` where `path` is a `(string | number)[]` and `index` a `number`: the element joins the elements as a slot, as in a literal
 * without a spread (it was a `bitcast double to ptr`, which `llc` refuses).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/spread-mixed-array.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a spread in an array of strings and numbers', () =>
{
    it('appends a number and a string next to the spread elements', () =>
    {
        const output = runProgram(`'use native';
import { puts } from 'std:libc';
type Path = (string | number)[];
function extend(path: Path, index: number): Path
{
    return [...path, index, 'end'];
}
export function main(): i32
{
    const path = extend(extend(['a'], 3), 4);
    puts('n ' + path.length);
    puts('0 ' + path[0]);
    puts('1 ' + path[1]);
    puts('2 ' + path[2]);
    puts('3 ' + path[3]);
    puts('4 ' + path[4]);
    return 0 as i32;
}
`);
        assert.strictEqual(output.trim(), 'n 5\n0 a\n1 3\n2 end\n3 4\n4 end');
    });
});
