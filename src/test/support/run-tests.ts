/**
 * The runner of `pnpm test`: each test file in its own process, without `node --test`.
 *
 * The parent process of `node --test` loops forever, at full CPU, when a test process ends with a
 * report message half written (`--test-force-exit`, a crash or a kill cut the pipe). Here a test
 * process writes to files, not to a pipe, and no message is decoded, so nothing can stall this one.
 *
 *     node dist/test/support/run-tests.js [node options] [files or globs]
 *
 * `PSOT_TEST_FILE_TIMEOUT` (ms) limits a file, `PSOT_TEST_CONCURRENCY` the number of files at once.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, globSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { Outcome, Result } from './run-reporter.js';

const fileLimit = Number(process.env.PSOT_TEST_FILE_TIMEOUT ?? 900_000);
const concurrency = Number(process.env.PSOT_TEST_CONCURRENCY ?? Math.max(1, availableParallelism() - 1));

const args = process.argv.slice(2).filter(arg => arg !== '--');
const options = args.filter(arg => arg.startsWith('-'));
const patterns = args.filter(arg => !arg.startsWith('-'));

const files = new Set<string>();
for (const pattern of patterns.length ? patterns : ['dist/**/*.test.js'])
{
    const found = globSync(pattern);
    if (!found.length)
    {
        console.error(`no test file matches ${pattern}`);
        process.exit(1);
    }
    for (const file of found)
        files.add(file);
}

const directory = mkdtempSync(join(tmpdir(), 'psot-tests-'));
/** The process groups of the running files */
const running = new Set<number>();

function killGroup(pid: number): void
{
    try
    {
        process.kill(-pid, 'SIGKILL');
    }
    catch
    {
        // nothing left in it
    }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
{
    process.on(signal, () =>
    {
        running.forEach(killGroup);
        rmSync(directory, { recursive: true, force: true });
        process.exit(1);
    });
}

const counts: Record<Outcome, number> = { pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
let suites = 0;
const failures: { name: string, location: string, error: string }[] = [];

function run(file: string, index: number): Promise<void>
{
    const output = join(directory, `${index}.out`);
    const results = join(directory, `${index}.jsonl`);
    const fd = openSync(output, 'w');
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const child = spawn(process.execPath, [
        '--enable-source-maps',
        '--import', new URL('./hang-guard.js', import.meta.url).href,
        '--test-timeout=600000',
        '--test-force-exit',
        '--test-reporter', new URL('./run-reporter.js', import.meta.url).href,
        '--test-reporter-destination=stdout',
        ...options,
        file,
    ], {
        stdio: ['ignore', fd, fd],
        env: { ...env, PSOT_TEST_RESULT: results, ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}) },
        // its own process group, so that what it started dies with it
        detached: true,
    });
    closeSync(fd);
    running.add(child.pid!);

    let timedOut = false;
    const timer = setTimeout(() =>
    {
        timedOut = true;
        killGroup(child.pid!);
    }, fileLimit);

    return new Promise(resolve =>
    {
        child.on('exit', (code, signal) =>
        {
            clearTimeout(timer);
            killGroup(child.pid!);
            running.delete(child.pid!);
            process.stdout.write(readFileSync(output));
            collect(file, results, timedOut ? `still running after ${fileLimit}ms, killed`
                : signal ? `killed by ${signal}`
                    : code ? `exited with code ${code}` : undefined);
            resolve();
        });
    });
}

/** Adds the results of one file; `ending` says why its process did not succeed */
function collect(file: string, path: string, ending: string | undefined): void
{
    const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
    let complete = false;
    let failed = false;
    for (const line of lines)
    {
        if (!line)
            continue;
        const result: Result = JSON.parse(line);
        if ('end' in result)
        {
            complete = true;
            continue;
        }
        if (result.suite)
            suites++;
        else
            counts[result.outcome]++;
        if (result.error !== undefined && (result.outcome === 'fail' || result.outcome === 'cancelled'))
        {
            failed = true;
            failures.push({ name: result.name, location: result.location, error: result.error });
        }
    }
    // a file that died, or failed outside of any test (a load error, a late exception), is a failure of its own
    if (!complete || (ending && !failed))
    {
        counts.fail++;
        failures.push({
            name: relative(process.cwd(), file),
            location: relative(process.cwd(), file),
            error: ending ?? 'exited before the end of its tests',
        });
    }
}

const start = performance.now();
const queue = [...files].sort();
let next = 0;
await Promise.all(Array.from({ length: concurrency }, async () =>
{
    while (next < queue.length)
    {
        const index = next++;
        await run(queue[index]!, index);
    }
}));
rmSync(directory, { recursive: true, force: true });

const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
const totals = {
    tests: total, suites, ...counts, duration_ms: performance.now() - start,
};
for (const [name, value] of Object.entries(totals))
    console.log(`ℹ ${name} ${value}`);

if (failures.length)
{
    console.log('\n✖ failing tests:');
    for (const { name, location, error } of failures)
        console.log(`\ntest at ${location}\n✖ ${name}\n${error.replace(/^/gm, '  ')}`);
    // not `process.exit`, which would cut what a pipe has not taken yet
    process.exitCode = 1;
}
