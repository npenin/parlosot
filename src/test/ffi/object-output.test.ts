import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const build = (dir: string, source: string, flags: string[]) =>
{
    fs.writeFileSync(path.join(dir, 'mod.tsn'), source);
    return spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', ...flags, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
};

const inTempDir = (body: (dir: string) => void) =>
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-object-output-'));
    try { body(dir); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

describe('object output', () =>
{
    it('writes an object a C program links against, with no runtime', () => inTempDir(dir =>
    {
        const result = build(dir, `let count: i32 = 0 as i32;
export function counter_next(n: i32): i32
{
    count = count + n;
    return count;
}`, ['--object', '--freestanding', '-o', 'mod.o']);
        assert.equal(result.status, 0, result.stdout + result.stderr);

        const symbols = spawnSync('nm', ['-g', 'mod.o'], { cwd: dir, encoding: 'utf8' }).stdout;
        assert.match(symbols, / T _?counter_next$/m);
        assert.doesNotMatch(symbols, /ECMAScript|main/);

        fs.writeFileSync(path.join(dir, 'main.c'), `#include <stdio.h>
int counter_next(int);
int main(void) { counter_next(2); printf("%d\\n", counter_next(40)); return 0; }
`);
        const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
        assert.equal(link.status, 0, link.stderr);
        assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout.trim(), '42');
    }));

    it('freestanding refuses code that needs the JS runtime', () => inTempDir(dir =>
    {
        const result = build(dir, `export function name_of(n: i32): string
{
    return "x" + n;
}`, ['--object', '--freestanding', '-o', 'mod.o']);
        assert.notEqual(result.status, 0);
        assert.match(result.stdout + result.stderr, /freestanding/i);
    }));
});
