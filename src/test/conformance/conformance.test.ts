import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases, type ConformanceCase, type Failure } from './cases.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

interface Execution
{
    ok: boolean;
    stdout: string;
    log: string;
}

function execute(command: string, args: string[], cwd: string, timeout: number): Promise<Execution>
{
    // no colors, whatever the caller's terminal asks for: Node's output is the reference
    const env = { ...process.env, FORCE_COLOR: '0' };
    return new Promise(resolve => execFile(command, args, { cwd, env, timeout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        (error, stdout, stderr) => resolve({ ok: !error, stdout, log: `${stdout}\n${stderr}\n${error?.message ?? ''}` })));
}

interface Result
{
    outcome: 'pass' | Failure;
    detail: string;
    /** what `--check-values` reported, however the case ends */
    mixes?: string[];
}

/** the build of one case: where it is, and what the compiler said */
interface Build
{
    dir: string;
    source: string;
    executable: string;
    ok: boolean;
    log: string;
}

const builds = new Map<ConformanceCase, Build>();

function prepare(test: ConformanceCase): Build
{
    // inside the repository, so the CLI resolves it like any other program; it writes its .ll / .o files here
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-conformance-'));
    const program = `${test.decls ?? ''}\nexport function main(): i32\n{\n${test.main}\nreturn 0 as i32;\n}\n`;
    const source = path.join(dir, 'main.tsn');
    fs.writeFileSync(source, program);
    fs.writeFileSync(path.join(dir, 'reference.ts'), `${program}main();\n`);
    const build: Build = { dir, source, executable: path.join(dir, 'program'), ok: false, log: '' };
    builds.set(test, build);
    return build;
}

const buildArguments = (build: Build): string[] => [build.source, '--arch', process.arch, '-o', build.executable, '--check-values'];
const config = ['-c', path.join(repoRoot, 'compiler.config.json')];

/**
 * Builds every case before any runs. By default a few batches (`cli --batch`) build them: each compiles the runtime once.
 * `PSOT_CONFORMANCE_BATCH=0` runs the CLI once per case instead, as a program is built on its own.
 */
async function buildAll(all: Build[]): Promise<void>
{
    if (process.env.PSOT_CONFORMANCE_BATCH === '0')
    {
        let next = 0;
        await Promise.all(Array.from({ length: 4 }, async () =>
        {
            while (next < all.length)
            {
                const build = all[next++]!;
                const result = await execute(process.execPath, [path.join(repoRoot, 'dist/cli.js'), ...buildArguments(build), ...config], build.dir, 300_000);
                build.ok = result.ok;
                build.log = result.log;
            }
        }));
        return;
    }

    const batches = Math.min(4, all.length);
    await Promise.all(Array.from({ length: batches }, async (_, batch) =>
    {
        const mine = all.filter((_, index) => index % batches === batch);
        const list = path.join(repoRoot, `tmp-conformance-batch-${process.pid}-${batch}.jsonl`);
        fs.writeFileSync(list, mine.map(build => JSON.stringify([...buildArguments(build), '--log', path.join(build.dir, 'build.log')])).join('\n') + '\n');
        try
        {
            const result = await execute(process.execPath, [path.join(repoRoot, 'dist/cli.js'), '--batch', list, ...config], repoRoot, 60_000 + 60_000 * mine.length);
            const outcomes = new Map<number, boolean>();
            for (const line of result.stdout.split('\n'))
                if (line.startsWith('psot-batch '))
                {
                    const report = JSON.parse(line.substring('psot-batch '.length)) as { job?: number; success?: boolean };
                    if (report.job !== undefined)
                        outcomes.set(report.job, !!report.success);
                }
            mine.forEach((build, index) =>
            {
                build.ok = outcomes.get(index) ?? false;
                const log = path.join(build.dir, 'build.log');
                build.log = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
                if (!outcomes.has(index))
                    build.log += `\nthe batch did not report this program:\n${result.log.slice(-3000)}`;
            });
        }
        finally
        {
            fs.rmSync(list, { force: true });
        }
    }));
}

async function run(test: ConformanceCase): Promise<Result>
{
    const build = builds.get(test)!;
    try
    {
        const node = await execute(process.execPath, ['--experimental-transform-types', path.join(build.dir, 'reference.ts')], build.dir, 60_000);
        assert.ok(node.ok, `invalid case, Node rejects it:\n${node.log}`);

        const mixes = build.log.split('\n').filter(line => line.startsWith('JSValue mix'));
        if (!build.ok || !fs.existsSync(build.executable))
            return { outcome: 'compile-error', detail: build.log.slice(-3000), mixes };

        const native = await execute(build.executable, [], build.dir, 60_000);
        if (!native.ok)
            return { outcome: 'crash', detail: native.log.slice(-3000), mixes };
        if (native.stdout !== node.stdout)
            return { outcome: 'wrong-output', detail: `expected ${JSON.stringify(node.stdout)}, got ${JSON.stringify(native.stdout)}`, mixes };
        return { outcome: 'pass', detail: '', mixes };
    }
    finally
    {
        fs.rmSync(build.dir, { recursive: true, force: true });
    }
}

describe('ECMAScript conformance', () =>
{
    const score: Record<string, { passed: number; total: number }> = {};

    before(() => buildAll(Object.values(cases).flat().map(prepare)), { timeout: 3_600_000 });

    for (const [area, tests] of Object.entries(cases))
    {
        describe(area, { concurrency: 4 }, () =>
        {
            for (const test of tests)
            {
                it(test.name, async context =>
                {
                    const result = await run(test);
                    const counts = score[area] ??= { passed: 0, total: 0 };
                    counts.total++;
                    if (result.outcome === 'pass')
                        counts.passed++;

                    const expected = test.known ?? 'pass';
                    assert.equal(result.outcome, expected, result.outcome === 'pass'
                        ? `now passes: delete its \`known\` in cases.ts`
                        : `${result.outcome} (expected ${expected})\n${result.detail}`);
                    assert.deepEqual(result.mixes, [], 'a JSValue is used as a ptr, or the reverse, without a conversion');
                    // only reached when the case failed the way it is known to: reported, but not counted as a pass
                    if (test.known)
                        context.todo(`known ${test.known}`);
                });
            }
        });
    }

    after(() =>
    {
        const all = Object.values(score);
        const sum = (key: 'passed' | 'total') => all.reduce((total, counts) => total + counts[key], 0);
        const lines = Object.entries(score).map(([area, counts]) => `  ${area}: ${counts.passed}/${counts.total}`);
        console.log(`ECMAScript conformance: ${sum('passed')}/${sum('total')} cases match Node\n${lines.join('\n')}`);
    });
});
