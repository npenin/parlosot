import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const wasm3Source = path.join(repoRoot, '../../../../dialdeck/poc/third_party/wasm3/source');
const hasWasm3 = fs.existsSync(path.join(wasm3Source, 'wasm3.h')) && spawnSync('clang', ['--version']).status === 0;

/** a guest: imports env.dd_send(i32, i32) and env.add(i32, i32) -> i32; memory holds "hi" at 0; run() sends it and returns add(20, 22); bad() sends 65632 bytes */
const guest = `static const unsigned char WASM[] = { 0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x10, 0x03, 0x60, 0x02, 0x7f, 0x7f, 0x00, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x00, 0x01, 0x7f, 0x02, 0x19, 0x02, 0x03, 0x65, 0x6e, 0x76, 0x07, 0x64, 0x64, 0x5f, 0x73, 0x65, 0x6e, 0x64, 0x00, 0x00, 0x03, 0x65, 0x6e, 0x76, 0x03, 0x61, 0x64, 0x64, 0x00, 0x01, 0x03, 0x03, 0x02, 0x02, 0x02, 0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x16, 0x03, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x02, 0x03, 0x62, 0x61, 0x64, 0x00, 0x03, 0x0a, 0x1d, 0x02, 0x0e, 0x00, 0x41, 0x00, 0x41, 0x02, 0x10, 0x00, 0x41, 0x14, 0x41, 0x16, 0x10, 0x01, 0x0b, 0x0c, 0x00, 0x41, 0x00, 0x41, 0xe0, 0x80, 0x04, 0x10, 0x00, 0x41, 0x00, 0x0b, 0x0b, 0x08, 0x01, 0x00, 0x41, 0x00, 0x0b, 0x02, 0x68, 0x69 };`;

const host = `#include <stdio.h>
#include "wasm3.h"
${guest}
extern void link_imports(void * module);
int main(int argc, char ** argv)
{
    IM3Environment env = m3_NewEnvironment();
    IM3Runtime rt = m3_NewRuntime(env, 64 * 1024, NULL);
    IM3Module mod;
    if (m3_ParseModule(env, &mod, WASM, sizeof WASM)) return 2;
    if (m3_LoadModule(rt, mod)) return 3;
    link_imports(mod);
    IM3Function f;
    if (m3_FindFunction(&f, rt, argv[1])) return 4;
    M3Result r = m3_CallV(f);
    if (r) { printf("trap: %s\\n", r); return 0; }
    int32_t out;
    m3_GetResultsV(f, &out);
    printf("%s=%d\\n", argv[1], out);
    return 0;
}`;

let dir: string;
let libm3: string;

before(() =>
{
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-interop-'));
    if (!hasWasm3) return;
    // wasm3, built once for the file
    const sources = ['m3_api_libc', 'm3_api_meta_wasi', 'm3_api_tracer', 'm3_bind', 'm3_code', 'm3_compile', 'm3_core', 'm3_deterministic', 'm3_env', 'm3_exec', 'm3_function', 'm3_info', 'm3_module', 'm3_parse', 'm3_snapshot', 'm3_validate', 'm3_xxh64'];
    for (const source of sources)
        assert.equal(spawnSync('clang', ['-O1', '-w', '-I', wasm3Source, '-c', path.join(wasm3Source, source + '.c'), '-o', source + '.o'], { cwd: dir }).status, 0, source);
    libm3 = path.join(dir, 'libm3.a');
    assert.equal(spawnSync('ar', ['rcs', libm3, ...sources.map(s => s + '.o')], { cwd: dir }).status, 0);
    fs.writeFileSync(path.join(dir, 'host.c'), host);
});
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const extensions = ['-e', path.join(repoRoot, 'dist/extensions/decorators.js'), '-e', path.join(repoRoot, 'dist/extensions/wasm-interop.js')];

function compile(source: string): { status: number | null; output: string }
{
    fs.writeFileSync(path.join(dir, 'mod.tsn'), source);
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'mod.tsn', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json'), ...extensions], { cwd: dir, encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
}

function run(entry: string): string
{
    const link = spawnSync('clang', ['-O1', '-w', '-I', wasm3Source, 'host.c', 'mod.o', libm3, '-o', 'prog'], { cwd: dir, encoding: 'utf8' });
    assert.equal(link.status, 0, link.stderr);
    return spawnSync('./prog', [entry], { cwd: dir, encoding: 'utf8' }).stdout;
}

const program = `import { GuestCall } from 'std:wasm';
native function putchar(c: i32): i32;

@wasmInterop("env")
function dd_send(call: GuestCall, address: u32, length: i32): void
{
    if (!call.contains(address, length as u32))
    {
        call.trap = "out of bounds";
        return;
    }
    let i = 0 as i32;
    while (i < length)
    {
        putchar(call.memory[address + (i as u32)] as i32);
        i = i + (1 as i32);
    }
    putchar(10 as i32);
}

@wasmInterop("env")
function add(a: i32, b: i32): i32 { return a + b; }

export function link_imports(module: ptr): void
{
    wasmImports("env", module);
}`;

describe('@wasmInterop', { skip: !hasWasm3 }, () =>
{
    it('makes a function a wasm3 import: arguments, result and guest memory, linked by wasmImports', () =>
    {
        const build = compile(program);
        assert.equal(build.status, 0, build.output);
        assert.equal(run('run'), 'hi\nrun=42\n');
    });

    it('ends the guest with the trap the function sets', () =>
    {
        assert.equal(compile(program).status, 0);
        assert.equal(run('bad'), 'trap: out of bounds\n');
    });

    it('refuses a parameter that is not a wasm value type', () =>
    {
        const bad = compile(`@wasmInterop("env")\nfunction f(x: cstring): void { }`);
        assert.notEqual(bad.status, 0);
        assert.match(bad.output, /parameter 'x' must be i32, u32, i64 or u64/);
    });

    it('refuses wasmImports for a module nothing was declared for', () =>
    {
        const bad = compile(`export function link_imports(module: ptr): void { wasmImports("nope", module); }`);
        assert.notEqual(bad.status, 0);
        assert.match(bad.output, /no @wasmInterop\("nope"\) function is declared above/);
    });
});
