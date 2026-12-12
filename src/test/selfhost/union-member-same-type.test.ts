import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// A member read on a union whose members all give the same type is that type, not `number | number`: `Number(v.value)` is then
// the identity. Found self-compiling `Number(output.value)` after `output.kind === 'const-float' || output.kind === 'const-int'`.
describe('a member read on a union', () =>
{
    it('is the members type when every member gives the same one', () =>
    {
        const out = runProgram(`
interface F { kind: 'float'; value: number }
interface I { kind: 'int'; value: number }
interface S { kind: 'text'; value: string }
type V = F | I | S;
function numeric(v: V): number
{
    if (v.kind === 'float' || v.kind === 'int')
        return Number(v.value) + 1;
    return 0;
}
export function main(): i32
{
    console.log(numeric({ kind: 'float', value: 1.5 }), numeric({ kind: 'int', value: 2 }), numeric({ kind: 'text', value: 'x' }));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), '2.5 3 0');
    });
});
