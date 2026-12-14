import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a call of what an operator gives', () =>
{
    it('calls through a cast to a function type alias, and through `||` and `?:`', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
type Emit = (a: number) => number;
export function main(): i32
{
    const all: { emit?: Emit }[] = [{ emit: a => a + 1 }];
    const hook = all[0]!.emit;
    const twice: Emit = a => a * 2;
    puts('' + (hook as unknown as Emit)(1));
    puts('' + (hook || twice)(3));
    puts('' + (all.length > 1 ? hook! : twice)(5));
    return 0 as i32;
}
`).trim(), '2\n4\n10'));
});
