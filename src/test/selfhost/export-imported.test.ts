import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('an export list naming what the module imports', () =>
{
    it('passes the names on, renamed or not', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
import { marker, four, f } from './mid';
export function main(): i32
{
    puts('' + four + f() + (marker ? 'y' : 'n'));
    return 0 as i32;
}
`, {
        'leaf.ts': `
export const marker: object = { name: 'M' };
export const num: number = 4;
`,
        'mid.ts': `
import { marker, num } from './leaf';
export { marker, num as four };
export function f(): number { return num; }
`
    }).trim(), '44y'));
});
