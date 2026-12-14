import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('`String(x)` is a string, whatever `x` may be', () =>
{
    it('concatenates when `x` may be a symbol that the program only names as a type', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function keyed(k: string | number | Symbol): string
{
    return \`\${String(k)}:v\`;
}
function lower(k: string | symbol): string
{
    return 'k=' + String(k);
}
export function main(): i32
{
    puts(keyed('a'));
    puts(keyed(2));
    puts(lower('b'));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'a:v\n2:v\nk=b');
    });

    it('concatenates when the program also makes symbols', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function keyed(k: string | number | Symbol): string
{
    return 'k=' + String(k);
}
export function main(): i32
{
    puts(keyed(Symbol('x')));
    puts(keyed(3));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'k=Symbol(x)\nk=3');
    });
});
