import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWasm3, hasWasm3, wasm3Source } from './wasm3-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const deviceSource = path.join(repoRoot, '../../../../dialdeck/poc/device/src');
const imports = path.join(deviceSource, 'cardprog_imports.tsn');
const fixtures = path.join(repoRoot, 'src/test/ffi/fixtures/cardprog');
const available = hasWasm3 && fs.existsSync(imports) && fs.existsSync(path.join(deviceSource, 'cardprog.c'));

let dir: string;
let libm3: string;
before(() =>
{
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardprog-'));
    if (available)
        libm3 = buildWasm3(dir);
});
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/**
 * DialDeck's `cardprog_imports.tsn` (the host imports of a card program) against the C it replaces: the `m3ApiRawFunction`s and `L[]` of
 * `cardprog.c`, cut out of that file. A guest calls each of the 13 imports with known arguments, out-of-bounds ones included; the
 * results, the log lines, what reaches the hub and a hash of the guest's memory after each call must match.
 */
describe('cardprog imports in TSN', { skip: !available }, () =>
{
    it('behave as the C imports do, on 21 calls of a probe guest', () =>
    {
        const original = fs.readFileSync(path.join(deviceSource, 'cardprog.c'), 'utf8');
        const reference = original.slice(original.indexOf("/* The raw functions get the calling module's memory"), original.indexOf('#endif /* DD_TSN_IMPORTS */')).replace('static void link_host', 'void link_host');
        fs.writeFileSync(path.join(dir, 'ref.c'), `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdbool.h>
#include "wasm3.h"
typedef struct { bool used, dead; char id[32]; int sid; } prog_t;
void lv_log_add(int level, const char * file, uint32_t line, const char * func, const char * fmt, ...);
#define LV_LOG_USER(...) lv_log_add(4, "", 0, "", __VA_ARGS__)
#define LV_LOG_WARN(...) lv_log_add(2, "", 0, "", __VA_ARGS__)
void hub_recv(int sid, const uint8_t * data, size_t size, bool binary);
uint64_t host_time_ms(void);
${reference}`);

        const compiled = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), imports, '--object', '--freestanding', '-o', path.join(dir, 'tsn.o'), '-c', path.join(repoRoot, 'compiler.config.json'),
            '-e', path.join(repoRoot, 'dist/extensions/decorators.js'), '-e', path.join(repoRoot, 'dist/extensions/wasm-interop.js')], { cwd: dir, encoding: 'utf8' });
        assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);

        const build = (name: string, implementation: string) =>
        {
            const result = spawnSync('clang', ['-O1', '-w', '-I', wasm3Source, path.join(fixtures, 'host.c'), implementation, libm3, '-o', name], { cwd: dir, encoding: 'utf8' });
            assert.equal(result.status, 0, result.stderr);
        };
        build('with-c', path.join(dir, 'ref.c'));
        build('with-tsn', path.join(dir, 'tsn.o'));
        const run = (name: string) => spawnSync(path.join(dir, name), [path.join(fixtures, 'probe.wasm')], { encoding: 'utf8' }).stdout;

        const expected = run('with-c');
        assert.match(expected, /t_exit: program exited/);
        assert.match(expected, /hub_recv sid=7 size=5 bin=0: hello/);
        assert.equal(run('with-tsn'), expected);
    });
});
