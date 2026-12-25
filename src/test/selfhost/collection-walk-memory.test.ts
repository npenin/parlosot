/**
 * A `Map` or a `Set` that was walked once keeps nothing of what is deleted later: a queue stays as small as it is.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-walk-memory.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** what `ru_maxrss` counts: bytes on macOS, kilobytes elsewhere */
const unit = process.platform === 'darwin' ? 1 : 1024;

describe('the memory of a collection used as a queue', () =>
{
    it('does not grow with what is deleted after a loop, finished or left early, typed or any', () =>
    {
        const [last, ...grown] = runProgram(`
native function getrusage(who: i32, usage: Uint32Array): i32;
// (the most memory the program had so far, in megabytes: the field after two \`timeval\`)
function peak(): number
{
    const usage = new Uint32Array(128);
    getrusage(0 as i32, usage);
    return ((usage[8] as number) + (usage[9] as number) * 4294967296) * ${unit} / 1048576;
}
export function main(): i32
{
    const map = new Map<number, number>(), set = new Set<number>();
    // (calls through \`any\` keep memory of their own: a map that is never walked tells how much)
    const dynamic: any = new Map<number, number>(), unwalked: any = new Map<number, number>();
    map.set(0, 0); set.add(0); dynamic.set(0, 0); unwalked.set(0, 0);
    for (const [key, value] of map) if (key < 0) console.log(value);
    for (const value of set) break;
    for (const entry of dynamic) break;
    let before = peak();
    for (let i = 1; i <= 600000; i++) { unwalked.set(i, i); unwalked.delete(i - 1); }
    const usual = peak() - before;
    before = peak();
    for (let i = 1; i <= 600000; i++) { dynamic.set(i, i); dynamic.delete(i - 1); }
    const third = peak() - before - usual;
    before = peak();
    for (let i = 1; i <= 1500000; i++) { map.set(i, i); map.delete(i - 1); }
    const first = peak() - before;
    before = peak();
    for (let i = 1; i <= 1500000; i++) { set.add(i); set.delete(i - 1); }
    console.log(map.size + set.size + dynamic.size);
    console.log(first); console.log(peak() - before); console.log(third);
    return 0 as i32;
}
`).trim().split('\n');
        assert.strictEqual(last, '3');
        // (a small object for each deleted entry would be about 48 MB for the typed ones, 19 MB for the other)
        assert.deepStrictEqual(grown.map(size => Number(size) < 6), [true, true, true], `grown by ${grown.join(' / ')} MB`);
    });
});
