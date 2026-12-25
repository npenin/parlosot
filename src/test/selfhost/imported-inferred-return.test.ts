/**
 * A function without a written return type, imported by another module: it returns what its body returns, not nothing.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/imported-inferred-return.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('an imported function without a return type', () =>
{
    it('returns what its body returns', () =>
        assert.strictEqual(runProgram(`
import { adder, next, text, list, nothing } from './lib.js';
export function main(): i32
{
    const add = adder(-1);
    nothing(2);
    console.log(add(4), next(1) * 2, text(3).length, list(4).join('+'));
    return 0 as i32;
}
`, { 'lib.ts': `
export function adder(step: 1 | -1) { return (n: number): number => n + step; }
export function next(step: number) { return step + 1; }
export function text(step: number) { return 'v' + step; }
export function list(step: number) { return [step, step]; }
export function nothing(step: number) { step + 1; }
` }).trimEnd(), '3 4 2 4+4'));
});
