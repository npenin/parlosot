import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../..', import.meta.url));
const script = join(root, 'tools/test262-page.mjs');

describe('tools/test262-page.mjs', () =>
{
    it('derives the directory breakdown, the categories and appends to the history without duplicating a run', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 't262page-'));
        try
        {
            const rows = [
                { path: 'built-ins/Array/a.js', mode: 'sloppy', outcome: 'pass', category: 'pass', detail: '', ms: 1 },
                { path: 'built-ins/Array/a.js', mode: 'strict', outcome: 'compile-error', category: 'compile-error: x', detail: '', ms: 1 },
                { path: 'built-ins/Array/from/b.js', mode: 'sloppy', outcome: 'skip', category: 'skip: harness', detail: '', ms: 0 },
                { path: 'language/c.js', mode: 'sloppy', outcome: 'compile-error', category: 'compile-error: x', detail: '', ms: 1 },
            ];
            writeFileSync(join(dir, 'r.jsonl.gz'), gzipSync(rows.map(r => JSON.stringify(r)).join('\n') + '\n'));
            writeFileSync(join(dir, 'history.json'), JSON.stringify([{ date: '2026-12-10', kind: 'full', total: 10, passed: 1 }]));
            const run = () => spawnSync('node', [script, '--input', join(dir, 'r.jsonl.gz'), '--outdir', dir, '--date', '2026-12-15'], { encoding: 'utf8' });
            assert.equal(run().status, 0);
            assert.equal(run().status, 0); // idempotent
            const history = JSON.parse(readFileSync(join(dir, 'history.json'), 'utf8'));
            assert.equal(history.length, 2);
            assert.deepEqual(history[1], { date: '2026-12-15', kind: 'full', total: 4, passed: 1, skipped: 1, failed: 0, compileErrors: 2, crashed: 0, timedOut: 0 });
            const T262: any = new Function('window', readFileSync(join(dir, 'data.js'), 'utf8') + '; return window.T262;')({});
            const arr = T262.dirs.find((d: any[]) => d[0] === 'built-ins/Array');
            assert.deepEqual(arr, ['built-ins/Array', 3, 1, 0, 1, 0, 0, 1]);
            assert.ok(T262.dirs.some((d: any[]) => d[0] === 'built-ins/Array/from'));
            assert.equal(T262.categories[0].category, 'compile-error: x');
            assert.equal(T262.categories[0].count, 2);
        }
        finally { rmSync(dir, { recursive: true, force: true }); }
    });
});
