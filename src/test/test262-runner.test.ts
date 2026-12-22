import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompileService } from './test262/compile-service.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const cli = join(root, 'dist/cli.js');
const config = join(root, 'compiler.config.json');

describe('test262 compile service (one long-lived `cli --batch -` process)', () =>
{
    it('compiles several programs in one compiler process, reports failures and replaces a hung process', async () =>
    {
        const dir = mkdtempSync(join(root, 'tmp-test262-service-'));
        const service = new CompileService(cli, ['--arch', process.arch, '-c', config], root);
        try
        {
            const good = (name: string, code: number) =>
            {
                writeFileSync(join(dir, `${name}.tsn`), `export function main(): i32\n{\n    return ${code} as i32;\n}\n`);
                return service.compile(join(dir, `${name}.tsn`), join(dir, name), 300_000);
            };
            const first = await good('a', 3);
            assert.ok(first.ok, first.log);
            assert.ok(existsSync(join(dir, 'a')));
            writeFileSync(join(dir, 'bad.tsn'), 'export function main(): i32\n{\n    return nothing;\n}\n');
            const bad = await service.compile(join(dir, 'bad.tsn'), join(dir, 'bad'), 300_000);
            assert.equal(bad.ok, false);
            assert.match(bad.log, /bad\.tsn:\d+:\d+/, 'the log names the program and the line');
            const second = await good('b', 4);
            assert.ok(second.ok, second.log);
            assert.equal(service.starts, 1, 'the three programs shared one compiler process');
            assert.equal(spawnSync(join(dir, 'b')).status, 4);

            const hung = await service.compile(join(dir, 'a.tsn'), join(dir, 'a2'), 1);
            assert.equal(hung.timedOut, true);
            const after = await good('c', 5);
            assert.ok(after.ok, after.log);
            assert.equal(service.starts, 2, 'a new process after the timeout');
        }
        finally
        {
            await service.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

/**
 * The same files, scored by the batch compiler process and by one process per batch (`--spawn`), must give the same
 * outcome for every test. Slow (two runs of ~200 files): set PSOT_TEST262_EQUIVALENCE=1, or run `pnpm test262:equivalence`.
 */
describe('test262 runner: compiler service and process per batch agree', { skip: process.env.PSOT_TEST262_EQUIVALENCE ? false : 'set PSOT_TEST262_EQUIVALENCE=1' }, () =>
{
    it('gives the same outcome on a sample of at least 200 files', () =>
    {
        const out = mkdtempSync(join(root, 'tmp-test262-equivalence-'));
        try
        {
            const run = (name: string, ...flags: string[]) =>
            {
                const result = spawnSync(process.execPath, [join(root, 'dist/test/test262/run.js'), '--every', '250', '--out', join(out, name), ...flags], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
                assert.equal(result.status, 0, result.stderr);
                return JSON.parse(readFileSync(join(out, name, 'results.json'), 'utf8')) as Record<string, { outcome: string }>;
            };
            const service = run('service');
            const spawned = run('spawn', '--spawn');
            const files = new Set(Object.keys(service).map(id => id.replace(/ \((strict|sloppy)\)$/, '')));
            assert.ok(files.size >= 200, `${files.size} files`);
            assert.ok(Object.values(service).filter(r => r.outcome !== 'skip').length >= 20, 'some tests ran');
            assert.deepEqual(Object.fromEntries(Object.entries(service).map(([id, r]) => [id, r.outcome])),
                Object.fromEntries(Object.entries(spawned).map(([id, r]) => [id, r.outcome])));
        }
        finally
        {
            rmSync(out, { recursive: true, force: true });
        }
    });
});
