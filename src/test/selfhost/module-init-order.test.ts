import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('module initialisation order', () =>
{
    // the compiler's own `ecmascript-base/i1.ts` sits in the runtime's directory: it is initialised like any module, not first
    it('follows the imports of a module in a directory named like the runtime', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
import { all } from './narrowing';
export function main(): i32
{
    puts(all[0]!.name);
    return 0 as i32;
}
`, {
        'narrowing.ts': `
import { flag } from './ecmascript-base/flag';
export interface Named { name: string }
export const all: Named[] = [flag];
export function widen(): number { return 1; }
`,
        'ecmascript-base/flag.ts': `
import { widen } from '../narrowing';
export const flag = { name: 'flag' };
export function wide(): number { return widen(); }
`
    }).trim(), 'flag'));
});
