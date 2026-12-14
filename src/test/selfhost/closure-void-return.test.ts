/**
 * A function value that returns nothing, called where a value is expected, gives `undefined`: every closure returns a slot.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/closure-void-return.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const program = (callbacks: string) => `import { puts } from 'std:libc';
type V = { name: string };
function glue(write: (n: number) => V | undefined): void
{
    const result = write(1);
    puts(result ? 'value' : 'none');
}
function nothing(n: number): void { puts('named'); }
export function main(): i32
{
    ${callbacks}
    return 0 as i32;
}
`;

describe('a function returning nothing, called for a value', () =>
{
    it('gives `undefined` from a block arrow without `return`, with a bare one or with `return undefined`', () =>
    {
        assert.deepEqual(runProgram(program(`glue(n => { puts('a'); });
    glue(n => { puts('b'); return; });
    glue(n => { puts('c'); return undefined; });
    glue(n => { return { name: 'x' }; });`)).trim().split('\n'), ['a', 'none', 'b', 'none', 'c', 'none', 'value']);
    });

    it('gives `undefined` from a named `void` function', () =>
    {
        assert.deepEqual(runProgram(program('glue(nothing);')).trim().split('\n'), ['named', 'none']);
    });
});
