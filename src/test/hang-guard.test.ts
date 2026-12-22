import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const guard = new URL('./support/hang-guard.js', import.meta.url).href;

/** Runs one test file the way `pnpm test` does, with limits short enough to reach */
function run(body: string)
{
    const directory = mkdtempSync(join(tmpdir(), 'psot-hang-'));
    const file = join(directory, 'hang.test.mjs');
    writeFileSync(file, `import { it } from 'node:test';\nimport { spawnSync, execFileSync } from 'node:child_process';\n${body}\n`);
    // inside a test file's process, a nested `node --test` would otherwise run nothing
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    try
    {
        return spawnSync(process.execPath, ['--import', guard, '--test-timeout=1000', '--test-force-exit', '--test', file], {
            encoding: 'utf8',
            env: { ...env, PSOT_TEST_CHILD_TIMEOUT: '500', PSOT_TEST_FILE_TIMEOUT: '3000' },
            timeout: 60_000,
        });
    }
    finally
    {
        rmSync(directory, { recursive: true, force: true });
    }
}

describe('hang guard', () =>
{
    const sleeper = `process.execPath, ['-e', 'setTimeout(() => {}, 60000)']`;

    for (const [name, body, message] of [
        ['an asynchronous hang that keeps a handle open', `it('hangs', () => new Promise(() => setInterval(() => {}, 100)));`, /test timed out after 1000ms/],
        ['a hung `spawnSync`', `it('hangs', () => { spawnSync(${sleeper}); });`, /hang guard: child process still running after 500ms/],
        ['a hung `execFileSync`', `it('hangs', () => { execFileSync(${sleeper}); });`, /hang guard: child process still running after 500ms/],
        ['an endless loop', `it('hangs', () => { for (;;) { } });`, /hang guard: .*hang\.test\.mjs still running after 3000ms/],
    ] as const)
    {
        it(`fails ${name}`, () =>
        {
            const { status, stdout, stderr } = run(body);
            assert.equal(status, 1, `${stdout}\n${stderr}`);
            assert.match(stdout + stderr, message);
        });
    }
});
