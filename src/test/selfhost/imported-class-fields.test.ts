import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('fields of a class reached through an imported function', () =>
{
    it('keep the types the class declares', () =>
    {
        const out = runProgram(`import { get } from './lib.js';
export function main(): i32
{
    const s = get();
    console.log(s.count > 17, s.count + 1, s.name.length, s.flag);
    return 0 as i32;
}
`, { 'lib.tsn': `export class S
{
    count: number = 20;
    name: string = 'ab';
    flag: boolean = true;
}
export function get(): S { return new S(); }
` });
        assert.equal(out.trim(), 'true 21 2 true');
    });
});
