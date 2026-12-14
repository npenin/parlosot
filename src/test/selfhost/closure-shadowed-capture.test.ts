import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a closure that uses a variable a closure inside it declares again', () =>
{
    it('still captures the outer one', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const outer = () =>
    {
        let s = 0;
        const step = () =>
        {
            s = s + 1;
            const inner = () =>
            {
                let s = 10;
                const st = () => { if (s === 10) { s = 11; } return s; };
                return st();
            };
            return inner() + s;
        };
        return step();
    };
    puts('a=' + outer());
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'a=12');
    });
});
