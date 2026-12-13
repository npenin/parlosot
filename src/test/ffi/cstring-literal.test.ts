import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('cstring literals', () =>
{
    it('are NUL-terminated constants of the program, also as enum members, with no allocation', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-cstring-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'mod.tsn'), `native function puts(s: cstring): i32;
enum Gesture { Tap = "tap", Long = "long" }
export function say(): i32
{
    const s: cstring = "hello";
    puts(s);
    return puts(Gesture.Long);
}`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);

            const undefinedSymbols = spawnSync('nm', ['-u', 'mod.o'], { cwd: dir, encoding: 'utf8' }).stdout;
            assert.doesNotMatch(undefinedSymbols, /calloc|memcpy/);

            fs.writeFileSync(path.join(dir, 'main.c'), '#include <stdio.h>\nint say(void);\nint main(void) { say(); return 0; }\n');
            const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
            assert.equal(link.status, 0, link.stderr);
            assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout, 'hello\nlong\n');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('give an enum its storage type: a byte-sized key in a C struct, cstring members', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-cstring-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'mod.tsn'), `enum Key: u8 { A = 1, B = 2 }
enum Name: cstring { Home = "home", Back = "back" }
native class Ev
{
    key: Key;
    n: i32;
}
export function key_of(e: Ev): i32 { return e.key as i32; }
export function set_key(e: Ev): void { e.key = Key.B; }
export function ev_size(): i32 { return sizeof<Ev>(); }
export function name_of(): cstring { return Name.Back; }`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);
            fs.writeFileSync(path.join(dir, 'main.c'), `#include <stdint.h>
#include <stdio.h>
struct ev { uint8_t key; int32_t n; };
int32_t key_of(struct ev *); void set_key(struct ev *); int32_t ev_size(void); const char *name_of(void);
int main(void)
{
    struct ev e = { 1, 0 };
    printf("%d ", key_of(&e)); set_key(&e);
    printf("%d %d %s\\n", e.key, ev_size() == (int32_t)sizeof(struct ev), name_of());
    return 0;
}
`);
            const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
            assert.equal(link.status, 0, link.stderr);
            assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout, '1 2 1 back\n');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
