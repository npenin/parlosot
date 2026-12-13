import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Compiles `source` to a freestanding object and links it with the C program `main`; returns what it printed. */
const runWithC = (source: string, main: string): string =>
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-inline-'));
    try
    {
        fs.writeFileSync(path.join(dir, 'mod.tsn'), source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        assert.equal(build.status, 0, build.stdout + build.stderr);
        fs.writeFileSync(path.join(dir, 'main.c'), main);
        const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
        assert.equal(link.status, 0, link.stderr);
        const run = spawnSync('./prog', { cwd: dir, encoding: 'utf8' });
        assert.equal(run.status, 0, run.stdout + run.stderr);
        return run.stdout.trim();
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

describe('inline properties', () =>
{
    it('stores an array inside the struct, at the C layout', () =>
    {
        const out = runWithC(`native class Peer
{
    count: i32;
    inline id: u8[8];
    last: i32;
}
export function peer_set(p: Peer, i: i32, v: u8): void
{
    p.id[i] = v;
}
export function peer_get(p: Peer, i: i32): u8
{
    return p.id[i];
}
export function peer_length(p: Peer): i32
{
    return p.id.length;
}`, `#include <stdint.h>
#include <stdio.h>
struct peer { int32_t count; uint8_t id[8]; int32_t last; };
void peer_set(struct peer *, int32_t, uint8_t);
uint8_t peer_get(struct peer *, int32_t);
int32_t peer_length(struct peer *);
int main(void)
{
    struct peer p = { 7, {0}, 9 };
    peer_set(&p, 3, 42);
    peer_set(&p, 7, 5);
    printf("%d %d %d %d %d %d\\n", p.id[3], p.id[7], p.count, p.last, peer_get(&p, 3), peer_length(&p));
    return 0;
}`);
        assert.equal(out, '42 5 7 9 42 8');
    });

    it('nests arrays: a row is a pointer into the struct', () =>
    {
        const out = runWithC(`native class Table
{
    inline rows: u8[4][3];
}
export function table_set(t: Table, row: i32, col: i32, v: u8): void
{
    t.rows[row][col] = v;
}`, `#include <stdint.h>
#include <stdio.h>
struct table { uint8_t rows[3][4]; };
void table_set(struct table *, int32_t, int32_t, uint8_t);
int main(void)
{
    struct table t = {{{0}}};
    table_set(&t, 2, 1, 9);
    printf("%d %d\\n", t.rows[2][1], t.rows[0][0]);
    return 0;
}`);
        assert.equal(out, '9 0');
    });

    it('sizeof and offsetof give the C layout', () =>
    {
        const out = runWithC(`native class Peer
{
    flag: u8;
    count: i32;
    inline id: u8[33];
    big: u64;
    name: cstring;
}
export function peer_size(): i32 { return sizeof<Peer>(); }
export function off_flag(): i32 { return offsetof<Peer>("flag"); }
export function off_count(): i32 { return offsetof<Peer>("count"); }
export function off_id(): i32 { return offsetof<Peer>("id"); }
export function off_big(): i32 { return offsetof<Peer>("big"); }
export function off_name(): i32 { return offsetof<Peer>("name"); }`, `#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
struct peer { uint8_t flag; int32_t count; uint8_t id[33]; uint64_t big; const char *name; };
int32_t peer_size(void); int32_t off_flag(void); int32_t off_count(void); int32_t off_id(void); int32_t off_big(void); int32_t off_name(void);
int main(void)
{
    int ok = peer_size() == (int32_t)sizeof(struct peer) && off_flag() == offsetof(struct peer, flag) && off_count() == offsetof(struct peer, count)
        && off_id() == offsetof(struct peer, id) && off_big() == offsetof(struct peer, big) && off_name() == offsetof(struct peer, name);
    printf("%s %d\\n", ok ? "same" : "different", peer_size());
    return 0;
}`);
        assert.match(out, /^same \d+$/);
    });

    it('stores a native class by value', () =>
    {
        const out = runWithC(`native class Point
{
    x: i32;
    y: i32;
}
native class Shape
{
    id: u8;
    inline origin: Point;
    last: u8;
}
export function shape_set(s: Shape, x: i32, y: i32): void
{
    s.origin.x = x;
    s.origin.y = y;
}
export function shape_sum(s: Shape): i32
{
    return s.origin.x + s.origin.y;
}
export function shape_size(): i32 { return sizeof<Shape>(); }
export function origin_offset(): i32 { return offsetof<Shape>("origin"); }`, `#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
struct point { int32_t x, y; };
struct shape { uint8_t id; struct point origin; uint8_t last; };
void shape_set(struct shape *, int32_t, int32_t);
int32_t shape_sum(struct shape *);
int32_t shape_size(void);
int32_t origin_offset(void);
int main(void)
{
    struct shape s = { 1, { 0, 0 }, 2 };
    shape_set(&s, 30, 12);
    printf("%d %d %d %d %d %d\\n", s.origin.x, s.origin.y, shape_sum(&s), s.id, s.last, shape_size() == (int32_t)sizeof(struct shape) && origin_offset() == (int32_t)offsetof(struct shape, origin));
    return 0;
}`);
        assert.equal(out, '30 12 42 1 2 1');
    });

    it('decays an inline array to its address where a pointer is wanted', () =>
    {
        const out = runWithC(`native function fill(p: ptr, n: i32, v: u8): void;
native class Peer
{
    inline id: u8[6];
}
export function peer_fill(p: Peer, v: u8): void
{
    fill(p.id, p.id.length, v);
}`, `#include <stdint.h>
#include <stdio.h>
struct peer { uint8_t id[6]; };
void fill(void *p, int32_t n, uint8_t v) { for (int i = 0; i < n; i++) ((uint8_t *)p)[i] = v; }
void peer_fill(struct peer *, uint8_t);
int main(void)
{
    struct peer p = {{0}};
    peer_fill(&p, 7);
    printf("%d %d\\n", p.id[0], p.id[5]);
    return 0;
}`);
        assert.equal(out, '7 7');
    });

    it('stores an inline variable in the module (a global) or on the stack (a local)', () =>
    {
        const out = runWithC(`inline let names: u8[4][3];
export function set_name(i: i32, c: u8): void
{
    names[i][0] = c;
}
export function get_name(i: i32): u8
{
    return names[i][0];
}
export function local_sum(): i32
{
    inline let b: u8[4];
    b[3] = 5 as u8;
    b[0] = 2 as u8;
    return (b[0] as i32) + (b[1] as i32) + (b[3] as i32) + (b.length as i32);
}`, `#include <stdint.h>
#include <stdio.h>
void set_name(int32_t, uint8_t);
uint8_t get_name(int32_t);
int32_t local_sum(void);
int main(void)
{
    set_name(2, 9);
    printf("%d %d %d\\n", get_name(2), get_name(1), local_sum());
    return 0;
}`);
        assert.equal(out, '9 0 11');
    });

    it('rejects a length on a property that is not inline', () =>
    {
        assert.throws(() => runWithC(`native class Peer
{
    id: u8[8];
}
export function f(p: Peer): void {}`, 'int main(void){return 0;}'), /has a length.*inline/i);
    });

    it('inline function: the body replaces the call', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-inline-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'mod.tsn'), `inline function is_digit(c: u8): boolean
{
    if (c < (48 as u8))
        return false;
    return c <= (57 as u8);
}
export function digit(c: u8): i32
{
    if (is_digit(c))
        return 1 as i32;
    return 0 as i32;
}`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);
            const symbols = spawnSync('nm', ['mod.o'], { cwd: dir, encoding: 'utf8' }).stdout;
            assert.doesNotMatch(symbols, /is_digit/, 'the function is inlined, so no copy of it is left');
            fs.writeFileSync(path.join(dir, 'main.c'), '#include <stdio.h>\nint digit(unsigned char);\nint main(void) { printf("%d%d%d\\n", digit(\'7\'), digit(\'x\'), digit(\'/\')); return 0; }\n');
            const link = spawnSync('clang', ['main.c', 'mod.o', '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
            assert.equal(link.status, 0, link.stderr);
            assert.equal(spawnSync('./prog', { cwd: dir, encoding: 'utf8' }).stdout, '100\n');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
