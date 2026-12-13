import { describe, it } from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import { runProgram } from './run-program.js';

// no string literal, `string` annotation or relative import: only the type of the result asks for the string class
describe('a string result in a module with bare imports only', () =>
{
    it('of a shim method reaches a libc function', () =>
    {
        const out = runProgram(`
import { process } from 'node:process';
import { puts } from 'std:libc';
export function main(): i32
{
    puts(process.cwd());
    return 0 as i32;
}
`);
        assert.ok(out.trim().length > 0);
    });

    it('of a shim function reaches a libc function', () =>
    {
        const out = runProgram(`
import { arch } from 'node:os';
import { puts } from 'std:libc';
export function main(): i32
{
    puts(arch());
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), os.arch());
    });

    it('that is an exported constant of a shim', () =>
    {
        const out = runProgram(`
import { sep } from 'node:path';
import { puts } from 'std:libc';
export function main(): i32
{
    puts(sep);
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), '/');
    });
});
