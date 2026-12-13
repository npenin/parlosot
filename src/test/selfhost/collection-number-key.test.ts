import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a string-keyed Map / Set asked for a number', () =>
{
    // (more than 8 entries go through the hash table, fewer are scanned)
    for (const size of [1, 40])
        it(`finds nothing, with ${size} entries`, () =>
        {
            const out = runProgram(`
import { puts } from 'std:libc';
function probe(m: Map<string, string>, s: Set<string>, key: string | number): void
{
    puts(m.get(key) ?? 'none');
    puts(m.has(key) ? 'has' : 'not');
    puts(s.has(key) ? 'has' : 'not');
    puts(m.delete(key) ? 'deleted' : 'kept');
    puts(s.delete(key) ? 'deleted' : 'kept');
}
export function main(): i32
{
    const m = new Map<string, string>();
    const s = new Set<string>();
    for (let i = 0; i < ${size}; i++)
    {
        m.set('k' + i, 'v' + i);
        s.add('k' + i);
    }
    // often enough for the hash table to be used again after a removal
    for (let i = 0; i < 20; i++)
        m.has(5);
    probe(m, s, 5);
    probe(m, s, 1.5);
    probe(m, s, -2);
    const hidden: any = 7;
    puts(m.has(hidden) ? 'has' : 'not');
    probe(m, s, 'k0');
    return 0 as i32;
}
`);
            const missing = 'none\nnot\nnot\nkept\nkept\n';
            assert.strictEqual(out.trim(), missing.repeat(3) + 'not\nv0\nhas\nhas\ndeleted\ndeleted');
        });

    it('finds nothing for a key of an integer type', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const m = new Map<string, string>();
    const s = new Set<string>();
    m.set('a', 'A');
    s.add('a');
    puts(m.get(3 as i32) ?? 'none');
    puts(m.has(100 as u8) ? 'has' : 'not');
    puts(s.has(1000 as i32) ? 'has' : 'not');
    puts(m.delete(70000 as u32) ? 'deleted' : 'kept');
    const n: i32 = 0 as i32;
    puts(s.delete(n) ? 'deleted' : 'kept');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'none\nnot\nnot\nkept\nkept');
    });
});

describe('an integer asked of a number-keyed Map / Set', () =>
{
    it('is the same key as the number', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const m = new Map<number, string>();
    m.set(5, 'five');
    m.set(7 as i32, 'seven');
    const s = new Set<number>();
    s.add(3);
    const i: i32 = 5 as i32;
    puts(m.has(i) ? 'has' : 'not');
    puts(m.get(7) ?? 'none');
    puts(s.has(3 as u8) ? 'has' : 'not');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'has\nseven\nhas');
    });
});
