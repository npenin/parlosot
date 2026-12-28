/**
 * An iterator of a `Map` that is kept, without the collector, optimized, and in `owned` code: it holds its collection.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-iterator-memory.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const kept = `
export function main(): i32
{
    const made = (): MapIterator<string> => { const map = new Map<string, number>(); for (let i = 0; i < 50; i++) map.set('k' + i, i); return map.keys(); };
    const keys = made();
    const junk: string[] = [];
    for (let i = 0; i < 100000; i++) junk.push('j' + i);
    let n = 0;
    for (const key of keys) n += key.length;
    console.log(n, keys.next().done);
    const map = new Map<string, number>([['a', 1]]), values: any = map.values();
    map.set('b', 2); map.delete('a');
    console.log([...values].join());
    return 0 as i32;
}
`;

describe('an iterator that is kept', () =>
{
    for (const flags of [[], ['--no-gc'], ['-O'], ['-O', '--no-gc']])
        it(flags.join(' ') || 'with the collector', () =>
        {
            const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-iterator-memory-'));
            try
            {
                fs.writeFileSync(path.join(dir, 'main.ts'), kept);
                const run = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.ts', '-r', ...flags, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
                assert.strictEqual(run.status, 0, run.stdout + run.stderr);
                assert.match(run.stdout, /140 true\n2\n/);
            }
            finally
            {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });

    it('in owned code', () => assert.strictEqual(runProgram(`
class Holder { names: Map<string, number>; constructor() { this.names = new Map<string, number>(); this.names.set('a', 1); this.names.set('b', 2); } }
owned function total(): number
{
    const map = new Map<string, number>([['a', 1], ['b', 2]]);
    let sum = 0;
    for (const v of map.values()) sum += v;
    const it = map.values();
    return sum + it.next().value!;
}
owned function read(holder: Holder): string
{
    const it = holder.names.keys();
    holder.names.set('c', 3);
    let text = '';
    for (const k of it) text += k;
    return text;
}
export owned function main(): i32
{
    console.log(total(), read(new Holder()));
    return 0 as i32;
}
`).trimEnd(), '4 abc'));
});
