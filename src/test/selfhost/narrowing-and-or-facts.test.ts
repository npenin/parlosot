import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// `a !== undefined && b` being false does not make `a` undefined: only `b` may be what failed. Found self-compiling:
// `(methodFunction ?? funcType)` after `calleeNumeric = methodFunction !== undefined && ...` read as `funcType`.
describe('narrowing through `&&` / `||` when only one operand narrows', () =>
{
    it('does not narrow on the side where either operand decided', () =>
    {
        const out = runProgram(`
interface Fn { kind: string }
function after(mf: Fn | undefined, other: Fn, flag: boolean): string
{
    if (mf !== undefined && flag) return 'a';
    return (mf ?? other).kind;
}
function alias(mf: Fn | undefined, other: Fn, flag: boolean): string
{
    const numeric = mf !== undefined && flag;
    const result = numeric ? other : (mf ?? other);
    return result.kind;
}
function either(mf: Fn | undefined, other: Fn, flag: boolean): string
{
    if (mf === undefined || flag) return (mf ?? other).kind;
    return mf.kind;
}
export function main(): i32
{
    console.log(after({ kind: 'mf' }, { kind: 'other' }, false), alias({ kind: 'mf' }, { kind: 'other' }, false), either({ kind: 'mf' }, { kind: 'other' }, true));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'mf mf mf');
    });
});
