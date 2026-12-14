import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('an imported function used as a value in two modules', () =>
{
    it('links', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
import { twice, apply } from './leaf';
import { four } from './other';
export function main(): i32
{
    puts('' + apply(twice, 3) + four());
    return 0 as i32;
}
`, {
        'leaf.ts': `
export function twice(n: number): number { return n * 2; }
export function apply(f: (n: number) => number, n: number): number { return f(n); }
`,
        'other.ts': `
import { twice, apply } from './leaf';
export function four(): number { return apply(twice, 2); }
`
    }).trim(), '64'));
});
