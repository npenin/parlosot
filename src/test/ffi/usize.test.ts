import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('usize', () =>
{
    it('is a size_t: 64 bits on this machine, so a value past 32 bits goes through C intact', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-usize-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'mod.tsn'), `native function big(): usize;\nnative function isBig(n: usize): i32;\nexport function go(): i32 { return isBig(big()) + (41 as i32); }`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--object', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);
            fs.writeFileSync(path.join(dir, 'main.c'), '#include <stdio.h>\n#include <stddef.h>\nsize_t big(void) { return 5000000000ULL; }\nint isBig(size_t n) { return n == 5000000000ULL; }\nint go(void);\nint main(void) { printf("%d\\n", go()); return 0; }\n');
            const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
            assert.equal(link.status, 0, link.stderr);
            assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout.trim(), '42');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
