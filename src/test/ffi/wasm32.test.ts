import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRunner, buildWasm3, hasWasm3 } from './wasm3-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const hasWasmLd = spawnSync('wasm-ld', ['--version']).status === 0;

let dir: string;
let runner: string;
before(() =>
{
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm32-'));
    if (hasWasm3 && hasWasmLd)
        runner = buildRunner(dir, buildWasm3(dir));
});
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** the program is a freestanding wasm32 object, linked with C compiled by clang for wasm32, and run by wasm3 */
function build(tsn: string, c: string, extraObjects: string[] = []): void
{
    fs.writeFileSync(path.join(dir, 'mod.tsn'), tsn);
    fs.writeFileSync(path.join(dir, 'check.c'), c);
    const compiled = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--object', '--freestanding', '--arch', 'wasm32', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
    assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
    const clang = spawnSync('clang', ['--target=wasm32-unknown-emscripten', '-ffreestanding', '-nostdlib', '-O1', '-c', 'check.c', '-o', 'check.o'], { cwd: dir, encoding: 'utf8' });
    assert.equal(clang.status, 0, clang.stderr);
    const link = spawnSync('wasm-ld', ['--no-entry', '--export-all', 'mod.o', 'check.o', ...extraObjects, '-o', 'out.wasm'], { cwd: dir, encoding: 'utf8' });
    assert.equal(link.status, 0, link.stderr);
    // (a call and a definition that disagree on a signature are a warning, and a trap at run time)
    assert.doesNotMatch(link.stderr, /signature mismatch/);
}

const call = (name: string) => spawnSync(runner, [path.join(dir, 'out.wasm'), name], { encoding: 'utf8' }).stdout.trim();

describe('wasm32 objects', { skip: !(hasWasm3 && hasWasmLd) }, () =>
{
    it('lay a native class out as C does for wasm32: 4 byte pointers, sizeof and offsetof, and read a struct C filled', () =>
    {
        build(`native class P { a: u8; b: i32; link: ptr; n: u64; inline tag: u8[5]; }
native function make(): ptr;
export function size(): i32 { return sizeof<P>(); }
export function offLink(): i32 { return offsetof<P>("link"); }
export function offN(): i32 { return offsetof<P>("n"); }
export function read(): i32 { const p = make() as P; return p.b + (p.n as i32) + (p.tag[1] as i32); }`,
            `#include <stddef.h>
struct P { unsigned char a; int b; void * link; unsigned long long n; unsigned char tag[5]; };
static struct P g = { 1, 30, 0, 2, { 0, 10, 0, 0, 0 } };
void * make(void) { return &g; }
int c_size(void) { return sizeof(struct P); }
int c_off_link(void) { return offsetof(struct P, link); }
int c_off_n(void) { return offsetof(struct P, n); }`);
        assert.equal(call('c_size'), '32');
        assert.equal(call('size'), call('c_size'));
        assert.equal(call('offLink'), call('c_off_link'));
        assert.equal(call('offN'), call('c_off_n'));
        assert.equal(call('read'), '42');
    });

    it('type a C header as ILP32: a size_t is 32 bits', () =>
    {
        fs.writeFileSync(path.join(dir, 'sized.h'), 'typedef unsigned long size_t;\nsize_t measure(size_t n);\n');
        fs.writeFileSync(path.join(dir, 'sized.c'), 'typedef unsigned long size_t;\nsize_t measure(size_t n) { return n + 2; }\n');
        assert.equal(spawnSync('clang', ['--target=wasm32-unknown-emscripten', '-ffreestanding', '-nostdlib', '-c', 'sized.c', '-o', 'sized.o'], { cwd: dir }).status, 0);
        build(`import { measure } from './sized.o' with { header: 'sized.h' };\nexport function go(): i32 { return measure(40 as u32) as i32; }`, 'int unused;', ['sized.o']);
        assert.equal(call('go'), '42');
    });

    it('give usize the width of the target: a size_t declared by hand matches C', () =>
    {
        build(`native function measure(n: usize): usize;\nexport function go(): i32 { return measure(40 as usize) as i32; }`,
            `typedef unsigned long size_t;\nsize_t measure(size_t n) { return n + 2; }`);
        assert.equal(call('go'), '42');
    });

    it('declare a method of a class from another module with its receiver', () =>
    {
        fs.writeFileSync(path.join(dir, 'owner.ts'), `export native class Box { size: u32; has(a: u32, l: u32): i32 { if (a <= this.size) { return 1 as i32; } return 0 as i32; } }
export function make(): Box { const b = new Box(); b.size = 10 as u32; return b; }`);
        build(`import { Box, make } from './owner.js';\nexport function go(): i32 { const b = make(); return b.has(4 as u32, 1 as u32) + (41 as i32); }`,
            'static unsigned char heap[256]; static int top;\nvoid * calloc(unsigned long n, unsigned long size) { void * p = heap + top; top += n * size; return p; }');
        assert.equal(call('go'), '42');
    });
});
