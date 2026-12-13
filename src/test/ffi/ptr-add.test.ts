import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('ptr.add', () =>
{
    it('moves a pointer by a number of bytes, whatever the integer type, and chains', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ptradd-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'mod.tsn'), `native function make(): ptr;
native function fill(dst: ptr, n: i32): void;
export function go(): i32
{
    const p = make();
    const a = p.add(2 as u32)[0] as i32;                   // 30
    const b = p.add(1 as i32).add(1 as usize)[0] as i32;   // 30
    const c = p.add(3 as i64)[0] as i32;                   // 40
    fill(p.add(4 as u32), 7 as i32);
    return a + b + c + (p.add(4 as u32)[0] as i32) - (92 as i32) + (p[0] as i32) - (10 as i32) + (42 as i32);
}`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--object', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);
            fs.writeFileSync(path.join(dir, 'main.c'), '#include <stdio.h>\nstatic unsigned char data[8] = { 10, 20, 30, 40, 50, 60, 70, 80 };\nvoid * make(void) { return data; }\nvoid fill(unsigned char * dst, int n) { dst[0] = n; }\nint go(void);\nint main(void) { printf("%d\\n", go()); return 0; }\n');
            const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
            assert.equal(link.status, 0, link.stderr);
            // 30 + 30 + 40 + 7 - 92 + 10 - 10 + 42 = 57
            assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout.trim(), '57');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('is not a method of a user class that has its own add', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ptradd-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'mod.tsn'), `native class Acc { total: i32; add(n: i32): i32 { this.total = this.total + n; return this.total; } }
export function go(): i32 { const a = new Acc(); a.add(40 as i32); return a.add(2 as i32); }`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--object', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);
            fs.writeFileSync(path.join(dir, 'main.c'), '#include <stdio.h>\nint go(void);\nint main(void) { printf("%d\\n", go()); return 0; }\n');
            assert.equal(spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir }).status, 0);
            assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout.trim(), '42');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
