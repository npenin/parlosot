/**
 * A number written as a type: `step: 1 | -1`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/number-literal-types.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a number as a type', () =>
{
    it('is a parameter, an alias, a field and a result', () =>
        assert.strictEqual(runProgram(`
type Digit = 1 | 2 | 0x10;
interface Step { by: -1 | 1; half: 0.5 }
const same = (d: Digit): Digit => d;
const twice = (d: 1 | 2 | 0x10) => d * 2;
function direction(up: boolean): 1 | -1 { return up ? 1 : -1; }
function mixed(v: 0 | 'none' | false): string { return v === 0 ? 'zero' : String(v); }
export function main(): i32
{
    const s: Step = { by: -1, half: 0.5 };
    console.log(same(16), twice(2), twice(16), direction(true), direction(false) - 1, s.by * 3, s.half);
    console.log(direction(false) === -1 ? 'down' : 'up', mixed(0), mixed('none'), mixed(false));
    const list: (1 | 2)[] = [1, 2];
    console.log(list.join('|'));
    return 0 as i32;
}
`).trimEnd(), '16 4 32 1 -2 -3 0.5\ndown zero none false\n1|2'));
});
