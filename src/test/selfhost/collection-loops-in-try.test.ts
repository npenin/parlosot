/** A loop over a `Map` or a `Set` inside a `try` that changes the collection, throws or leaves: what is read after the `catch` is right, optimized or not. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const skip = !['llc', 'clang'].every(tool => spawnSync(tool, ['--version']).status === 0) && 'needs llc and clang';

const program = `import { puts } from 'std:libc';
function risky(n: number, limit: number): number { if (n > limit) { throw new Error("big"); } return n; }
function numbers(): Map<number, number> { return new Map<number, number>([[1, 10], [2, 20], [3, 30], [4, 40], [5, 50]]); }
function rest(m: Map<number, number>): string { let text = ""; for (const [k, v] of m) { text = text + k + ":" + v + " "; } return text; }
function throws(limit: number): string
{
    const m = numbers(); let seen = 0, last = 0;
    try { for (const [k, v] of m) { last = k; seen = seen + v; m.delete(k); risky(k, limit); } } catch (e) { seen = seen + 1000; }
    return seen + " " + last + " " + m.size + " " + rest(m);
}
function leaves(at: number): string
{
    const m = numbers(); let last = 0;
    try { for (const k of m.keys()) { last = k; m.delete(k - 1); if (k === at) { break; } m.set(k + 10, last); if (m.size > 9) { break; } } risky(last, 3); last = 100; }
    catch (e) { last = last + 1000; } finally { m.delete(5); }
    return last + " " + m.size + " " + rest(m);
}
function returns(at: number): number
{
    const s = new Set<number>([1, 2, 3, 4]); let count = 0;
    try { for (const v of s) { count = count + 1; s.delete(v); if (v === at) { return count * 10 + s.size; } s.add(v + 100); if (count > 6) { risky(9, 1); } } }
    catch (e) { return count * 100 + s.size; } finally { count = 0; }
    return -1;
}
function insideLoop(): string
{
    const m = numbers(); let text = "";
    for (const [k, v] of m) { try { m.delete(k); if (k < 3) { m.set(k + 5, v + 1); } risky(k, 1); text = text + "a" + k; } catch (e) { text = text + "b" + k; if (k === 6) { continue; } m.delete(k + 1); } }
    return text + " " + rest(m);
}
function nested(): string
{
    const m = numbers(); let text = "", inner = 0;
    for (const k of m.keys())
    {
        try { for (const w of m.keys()) { inner = inner + 1; if (w === k + 1) { m.delete(w); risky(w, 0); } } } catch (e) { text = text + k + "/" + inner + " "; }
    }
    return text + rest(m);
}
function dynamic(limit: number): string
{
    const typed = numbers(), m: any = typed; let seen = 0;
    try { for (const [k, v] of m) { seen = seen + v; m.delete(k); risky(k, limit); } } catch (e) { seen = seen + 1000; }
    return seen + " " + m.size;
}
function each(limit: number): string
{
    const m = numbers(); let seen = 0;
    try { m.forEach((v, k) => { seen = seen + v; m.delete(k); risky(k, limit); }); } catch (e) { seen = seen + 1000; }
    return seen + " " + m.size + " " + rest(m);
}
export function main(): i32
{
    puts("throws " + throws(3) + "| " + throws(9));
    puts("leaves " + leaves(2) + "| " + leaves(4) + "| " + leaves(99));
    puts("returns " + returns(3) + " " + returns(99));
    puts("insideLoop " + insideLoop());
    puts("nested " + nested());
    puts("dynamic " + dynamic(3) + " | " + dynamic(9));
    puts("each " + each(3) + "| " + each(9));
    return 0 as i32;
}
`;

const expected = `throws 1100 4 1 5:50 | 150 5 0 
leaves 100 4 2:20 3:30 4:40 11:1 | 1004 4 4:40 11:1 12:2 13:3 | 1041 9 15:5 25:15 35:25 41:31 42:32 43:33 44:34 45:35 51:41 
returns 33 704
insideLoop a1b2b4b6b7 
nested 1/2 3/5 1:10 3:30 5:50 
dynamic 1100 1 | 150 0
each 1100 1 5:50 | 150 0 
`;

describe('a loop over a collection inside a try', { skip }, () =>
{
    for (const flags of [[], ['-O'], ['-O', '--no-gc']])
        it(flags.join(' ') || 'not optimized', () =>
        {
            const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-collection-try-'));
            try
            {
                fs.writeFileSync(path.join(dir, 'main.tsn'), program);
                const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
                const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.tsn', '--arch', arch, ...flags, '-o', 'program', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
                assert.equal(build.status, 0, build.stdout + build.stderr);
                assert.equal(spawnSync(path.join(dir, 'program'), { encoding: 'utf8', timeout: 20000 }).stdout, expected);
            }
            finally
            {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });
});
