/**
 * The string of a property name (`Object.keys`, `for in`, error messages) is kept per name address in a bounded, direct-mapped table
 * (`ObjectRuntime.fromKey`), so listing the same names again does not allocate: the same object gives the same strings, and a name that
 * left the table gets a fresh string with the right text, never the string of another name.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/from-key-cache.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const prelude = `
native class Layout
{
    strLength: u32;
    byteLength: u32;
    data: RawPointer<u8>;
}

function same(left: string, right: string): boolean
{
    const a = left as unknown as RawPointer<u8>;
    const b = right as unknown as RawPointer<u8>;
    if (a === b)
        return true;
    return false;
}
`;

const program = (body: string) => `'use native';
import { puts } from 'std:libc';
${prelude}
export function main(): i32
{
${body}
    return 0 as i32;
}
`;

describe('the strings of property names', () =>
{
    it('are the same object each time the names of an object are listed', () =>
    {
        const output = runProgram(program(`
    const record = { alpha: 1, beta: 2, gamma: 3 };
    const first = Object.keys(record);
    const second = Object.keys(record);
    let shared = 0;
    for (let i = 0; i < 3; i++)
        if (same(first[i]!, second[i]!)) shared++;
    puts(shared + ' ' + first.join(',') + ' ' + second.join(','));`));
        assert.strictEqual(output.trim(), '3 alpha,beta,gamma alpha,beta,gamma');
    });

    it('stay right when far more names than the table holds pass through it, and after collections', () =>
    {
        // 30000 objects with names of their own, each listed, over and over; a few kept names are checked again at the end
        const output = runProgram(program(`
    const kept: Record<string, number> = { first: 1, second: 2 };
    let wrong = 0;
    let big = 'abcdefgh';
    for (let i = 0; i < 8; i++) big = big + big;
    for (let round = 0; round < 3; round++)
    {
        for (let i = 0; i < 30000; i++)
        {
            const name = 'n' + round + '_' + i;
            const record: Record<string, number> = {};
            record[name] = i;
            const names = Object.keys(record);
            if (names.length !== 1 || names[0] !== name) wrong++;
            const filler = big + name;
            if (filler.length === 0) wrong++;
            if (i % 1000 === 0 && Object.keys(kept).join(',') !== 'first,second') wrong++;
        }
    }
    puts('' + wrong + ' ' + Object.keys(kept).join(','));`));
        assert.strictEqual(output.trim(), '0 first,second');
    });

    it('are the right strings when a name is met again through `any` (a cached string is not a text, a box or a copy)', () =>
    {
        // `p.reserved.add(...)` on an `any` asks for the string of the name "add" each time: the second call used to find a boxed address
        const output = runProgram(program(`
    const p: any = { reserved: new Set<string>(), other: new Set<string>() };
    p.reserved.add('x');
    p.other.add('y');
    p.reserved.add('z');
    let failed = '';
    for (let i = 0; i < 3; i++)
    {
        try { p.reserved.nothing(); } catch (e: any) { failed = failed + e.message + ';'; }
    }
    puts(failed + Object.keys(p).join(','));`));
        assert.strictEqual(output.trim(), 'nothing is not a function;nothing is not a function;nothing is not a function;reserved,other');
    });
});
