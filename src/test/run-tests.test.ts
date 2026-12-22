import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./support/run-tests.js', import.meta.url));

/** Runs `run-tests.js` on test files with these bodies */
function run(bodies: string[], options: string[] = [])
{
    const directory = mkdtempSync(join(tmpdir(), 'psot-run-'));
    const files = bodies.map((body, index) =>
    {
        const file = join(directory, `${index}.test.mjs`);
        writeFileSync(file, `import { describe, it } from 'node:test';\n${body}\n`);
        return file;
    });
    try
    {
        return spawnSync(process.execPath, [runner, ...options, ...files], {
            encoding: 'utf8',
            env: { ...process.env, PSOT_TEST_FILE_TIMEOUT: '5000' },
            timeout: 60_000,
        });
    }
    finally
    {
        rmSync(directory, { recursive: true, force: true });
    }
}

/** The totals the runner prints last */
function totals(stdout: string)
{
    return Object.fromEntries([...stdout.matchAll(/^ℹ (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/gm)]
        .map(match => [match[1], Number(match[2])]));
}

const passing = `it('passes', () => {});`;

describe('test runner', () =>
{
    it('adds up the results of all files', () =>
    {
        const { status, stdout } = run([
            `describe('suite', () => { it('passes', () => {}); it.skip('skipped', () => {}); it.todo('later'); });`,
            passing,
        ]);
        assert.equal(status, 0, stdout);
        assert.deepEqual(totals(stdout), { tests: 4, suites: 1, pass: 2, fail: 0, cancelled: 0, skipped: 1, todo: 1 });
    });

    it('lists a failing test and exits with 1', () =>
    {
        const { status, stdout } = run([
            `describe('suite', () => { it('breaks', () => { throw new Error('expected failure'); }); });`,
            passing,
        ]);
        assert.equal(status, 1, stdout);
        assert.deepEqual(totals(stdout), { tests: 2, suites: 1, pass: 1, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
        assert.match(stdout, /✖ failing tests:[^]*✖ suite > breaks\n  Error: expected failure/);
        // the totals and the list are printed once, for all files together
        assert.equal(stdout.match(/ℹ tests /g)?.length, 1, stdout);
        assert.equal(stdout.match(/✖ failing tests:/g)?.length, 1, stdout);
    });

    for (const [name, body, message] of [
        // the start of a report of `node --test` whose rest never comes: its parent process loops on it for ever
        ['a test process that leaves a report half written', `it('cut', () => { process.stdout.write(Buffer.from([0xff, 0x0f, 0x7f, 0, 0, 0])); process.exit(1); });`, /exited before the end of its tests|exited with code 1/],
        ['a file that does not load', `import './missing.js';`, /exited with code 1/],
        ['a killed test process', `it('dies', () => { process.kill(process.pid, 'SIGKILL'); });`, /killed by SIGKILL/],
        ['an endless loop', `it('hangs', () => { for (;;) { } });`, /still running after 5000ms, killed/],
    ] as const)
    {
        it(`reports ${name} and goes on`, () =>
        {
            const { status, stdout } = run([body, passing]);
            assert.equal(status, 1, stdout);
            assert.match(stdout, message);
            assert.equal(totals(stdout).pass, 1, stdout);
            assert.equal(totals(stdout).fail, 1, stdout);
        });
    }

    it('gives node options to the test processes', () =>
    {
        const { status, stdout } = run(
            [`it('wanted', () => {}); it('other', () => { throw new Error('not run'); });`],
            ['--test-name-pattern=wanted'],
        );
        assert.equal(status, 0, stdout);
        assert.equal(totals(stdout).pass, 1, stdout);
    });
});
