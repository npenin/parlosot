import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';

describe('Number(value)', () =>
{
    it('converts booleans, null, an any and a union of them, as ToNumber does', () =>
    {
        assert.strictEqual(runProgram(`
function show(flag: boolean, mixed: number | boolean | null, text: string | number, anything: any): void
{
    console.log(Number(flag), Number(mixed), Number(text), Number(anything));
}
export function main(): i32
{
    show(true, false, "12", null);
    show(false, null, 3, "4");
    show(true, 7, "x", true);
    return 0 as i32;
}
`), '1 0 12 0\n0 0 3 4\n1 7 NaN 1\n');
    });
});
