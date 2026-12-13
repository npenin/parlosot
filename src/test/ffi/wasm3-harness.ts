/** wasm3 built from the DialDeck checkout next to this repository, and a host that runs one export of a wasm file (tests only) */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const wasm3Source = path.join(repoRoot, '../../../../dialdeck/poc/third_party/wasm3/source');
export const hasWasm3 = fs.existsSync(path.join(wasm3Source, 'wasm3.h')) && spawnSync('clang', ['--version']).status === 0;

/** compile wasm3 into `dir/libm3.a` */
export function buildWasm3(dir: string): string
{
    const sources = ['m3_api_libc', 'm3_api_meta_wasi', 'm3_api_tracer', 'm3_bind', 'm3_code', 'm3_compile', 'm3_core', 'm3_deterministic', 'm3_env', 'm3_exec', 'm3_function', 'm3_info', 'm3_module', 'm3_parse', 'm3_snapshot', 'm3_validate', 'm3_xxh64'];
    for (const source of sources)
        assert.equal(spawnSync('clang', ['-O1', '-w', '-I', wasm3Source, '-c', path.join(wasm3Source, source + '.c'), '-o', source + '.o'], { cwd: dir }).status, 0, source);
    const library = path.join(dir, 'libm3.a');
    assert.equal(spawnSync('ar', ['rcs', library, ...sources.map(s => s + '.o')], { cwd: dir }).status, 0);
    return library;
}

/** `runner <file.wasm> <export>`: calls the export (no arguments), prints its i32 result or the trap */
export function buildRunner(dir: string, library: string): string
{
    fs.writeFileSync(path.join(dir, 'runner.c'), `#include <stdio.h>
#include <stdlib.h>
#include "wasm3.h"
int main(int argc, char ** argv)
{
    FILE * file = fopen(argv[1], "rb");
    if (!file) return 2;
    fseek(file, 0, SEEK_END); long size = ftell(file); fseek(file, 0, SEEK_SET);
    unsigned char * bytes = malloc(size); fread(bytes, 1, size, file); fclose(file);
    IM3Environment env = m3_NewEnvironment();
    IM3Runtime rt = m3_NewRuntime(env, 64 * 1024, NULL);
    IM3Module module;
    M3Result r = m3_ParseModule(env, &module, bytes, size);
    if (r) { printf("parse: %s\\n", r); return 3; }
    if ((r = m3_LoadModule(rt, module))) { printf("load: %s\\n", r); return 3; }
    IM3Function f;
    if ((r = m3_FindFunction(&f, rt, argv[2]))) { printf("find: %s\\n", r); return 4; }
    if ((r = m3_CallV(f))) { printf("trap: %s\\n", r); return 0; }
    int32_t out;
    m3_GetResultsV(f, &out);
    printf("%d\\n", out);
    return 0;
}
`);
    const runner = path.join(dir, 'runner');
    const built = spawnSync('clang', ['-O1', '-w', '-I', wasm3Source, 'runner.c', library, '-o', runner], { cwd: dir, encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    return runner;
}
