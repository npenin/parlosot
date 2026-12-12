/**
 * test262 runner: compiles test262 tests to native executables and scores them.
 *
 *     pnpm test262 [--batch 25] [--jobs 4] [--out build/test262] built-ins/Array language/expressions/addition ...
 *
 * Paths are relative to vendor/test262/test (a git submodule). Each test body becomes a function in a batch
 * program with a stand-in harness (harness.tsn), so the runtime modules are compiled once per batch instead of
 * once per test. A test that breaks the batch's compile is found from the error's line (or by splitting the
 * batch) and recorded as `compile-error`; a test that crashes or hangs the program is recorded as `crash` or
 * `timeout`, and the program is restarted after it.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const suiteRoot = path.join(repoRoot, 'vendor/test262/test');
const harnessSource = path.join(repoRoot, 'src/test/test262/harness.tsn');

type Outcome = 'pass' | 'fail' | 'compile-error' | 'crash' | 'timeout' | 'skip';

interface TestFile
{
    /** path relative to vendor/test262/test */
    file: string;
    body: string;
    /** error constructor name for a test that must throw at run time */
    throws?: string | undefined;
}

interface Result
{
    outcome: Outcome;
    detail: string;
}

interface Metadata
{
    includes: string[];
    flags: string[];
    features: string[];
    negative?: { phase: string; type: string } | undefined;
}

const supportedIncludes = new Set(['assert.js', 'sta.js', 'compareArray.js']);

// ---------------------------------------------------------------------------------------------------------- input

function parseArgs(argv: string[])
{
    const options = { batch: 25, jobs: Math.max(1, Math.min(4, os.availableParallelism() - 1)), out: path.join(repoRoot, 'build/test262'), paths: [] as string[] };
    for (let i = 0; i < argv.length; i++)
    {
        const arg = argv[i]!;
        if (arg === '--batch') options.batch = Number(argv[++i]!);
        else if (arg === '--jobs') options.jobs = Number(argv[++i]);
        else if (arg === '--out') options.out = path.resolve(argv[++i]!);
        else options.paths.push(arg);
    }
    if (!options.paths.length)
        throw new Error('give at least one path under vendor/test262/test, e.g. built-ins/Array');
    return options;
}

function collect(relative: string): string[]
{
    const full = path.join(suiteRoot, relative);
    if (!fs.existsSync(full))
        throw new Error(`not found: ${full} (run: git submodule update --init vendor/test262)`);
    if (fs.statSync(full).isFile())
        return [relative];
    return fs.readdirSync(full, { recursive: true, encoding: 'utf8' })
        .filter(name => name.endsWith('.js') && !name.includes('_FIXTURE'))
        .map(name => path.join(relative, name))
        .sort();
}

function list(yaml: string, key: string): string[]
{
    const inline = yaml.match(new RegExp(`^${key}:\\s*\\[([^\\]]*)\\]`, 'm'));
    if (inline)
        return inline[1]!.split(',').map(s => s.trim()).filter(Boolean);
    const block = yaml.match(new RegExp(`^${key}:\\s*\\n((?:\\s+-\\s*.*\\n?)+)`, 'm'));
    return block ? block[1]!.split('\n').map(s => s.replace(/^\s*-\s*/, '').trim()).filter(Boolean) : [];
}

function metadata(source: string): Metadata
{
    const yaml = source.match(/\/\*---([\s\S]*?)---\*\//)?.[1] ?? '';
    const negative = yaml.match(/^negative:\s*\n((?:[ \t]+\w+:.*(?:\n|$))+)/m)?.[1];
    return {
        includes: list(yaml, 'includes'),
        flags: list(yaml, 'flags'),
        features: list(yaml, 'features'),
        negative: negative ? { phase: negative.match(/phase:\s*(\S+)/)?.[1] ?? '', type: negative.match(/type:\s*(\S+)/)?.[1] ?? '' } : undefined,
    };
}

/** why a test is not run, or undefined to run it */
function skipReason(meta: Metadata): string | undefined
{
    for (const flag of ['module', 'async', 'raw', 'noStrict', 'CanBlockIsFalse', 'CanBlockIsTrue'])
        if (meta.flags.includes(flag))
            return `flag ${flag}`;
    if (meta.negative && meta.negative.phase !== 'runtime')
        return `negative ${meta.negative.phase}`;
    const missing = meta.includes.filter(name => !supportedIncludes.has(name));
    if (missing.length)
        return `harness ${missing.join(', ')}`;
    return undefined;
}

/** the test body, adapted to the stand-in harness */
function adapt(source: string): string
{
    return source
        .replace(/\/\*---[\s\S]*?---\*\//, '')
        .replace(/\bassert\.(\w+)\(/g, 'assert_$1(')
        .replace(/\$DONOTEVALUATE\(\)/g, 'throw "Test262: This statement should not be evaluated."');
}

// ---------------------------------------------------------------------------------------------------------- batch program

interface Program
{
    source: string;
    /** [first line, last line] of each test's code in the program, 1-based */
    spans: [number, number][];
}

function generate(tests: TestFile[]): Program
{
    const lines = fs.readFileSync(harnessSource, 'utf8').split('\n');
    lines.push(
        'function __describe(e: any): string { const text = String(e?.message ?? e); return text.split("\\n").join(" "); }',
        'function __errorName(e: any): string { return String(e?.name); }');
    const spans: [number, number][] = [];
    tests.forEach((test, i) =>
    {
        const first = lines.length + 1;
        lines.push(`function __t${i}(): void {`, ...test.body.split('\n'), '}');
        lines.push(`function __run${i}(): void {`, `console.error("S ${i}");`);
        if (test.throws)
            lines.push(`try { __t${i}(); console.error("R ${i} fail expected ${test.throws} to be thrown"); }`,
                `catch (e) { if (__errorName(e) === "${test.throws}") console.error("R ${i} pass"); else console.error("R ${i} fail threw " + __errorName(e) + ": " + __describe(e)); }`);
        else
            lines.push(`try { __t${i}(); console.error("R ${i} pass"); }`, `catch (e) { console.error("R ${i} fail " + __describe(e)); }`);
        lines.push('}');
        spans.push([first, lines.length]);
    });
    lines.push('export function main(): i32 {', 'const start = Number(process.argv[2] ?? "0");');
    tests.forEach((_, i) => lines.push(`if (start <= ${i}) __run${i}();`));
    lines.push('return 0 as i32;', '}', '');
    return { source: lines.join('\n'), spans };
}

// ---------------------------------------------------------------------------------------------------------- processes

interface Execution { ok: boolean; timedOut: boolean; stdout: string; stderr: string }

function execute(command: string, args: string[], cwd: string, timeout: number): Promise<Execution>
{
    return new Promise(resolve => execFile(command, args, { cwd, timeout, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: '0' } },
        (error, stdout, stderr) => resolve({ ok: !error, timedOut: !!error?.killed, stdout, stderr })));
}

/** compile errors that point into the program, as the line numbers they name */
function errorLines(log: string, file: string): number[]
{
    const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [...log.matchAll(new RegExp(`${escaped}:(\\d+):\\d+`, 'g'))].map(m => Number(m[1]));
}

function firstError(log: string): string
{
    const line = log.split('\n').find(l => /error|could not|unable|cannot|expected|failed|no plugin/i.test(l) && !l.startsWith('starting phase'));
    return (line ?? log.trim().split('\n').pop() ?? '').replace(/\s*\S*tmp-test262-\w+\/main\.tsn:\d+:\d+/g, '').trim().slice(0, 300);
}

class Runner
{
    results = new Map<string, Result>();
    compiles = 0;

    constructor(private arch: string) { }

    record(test: TestFile, outcome: Outcome, detail = '') { this.results.set(test.file, { outcome, detail }); }

    /** compile a batch; tests that break it are recorded and dropped. Returns the executable and the tests in it. */
    async build(tests: TestFile[]): Promise<{ dir: string; executable: string; tests: TestFile[] }[]>
    {
        let remaining = tests;
        while (remaining.length)
        {
            const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-test262-'));
            const source = path.join(dir, 'main.tsn');
            const executable = path.join(dir, 'program');
            const program = generate(remaining);
            fs.writeFileSync(source, program.source);
            this.compiles++;
            const build = await execute(process.execPath, [path.join(repoRoot, 'dist/cli.js'), source, '--arch', this.arch, '-o', executable,
                '-c', path.join(repoRoot, 'compiler.config.json')], dir, 600_000);
            if (build.ok && fs.existsSync(executable))
                return [{ dir, executable, tests: remaining }];

            fs.rmSync(dir, { recursive: true, force: true });
            const log = `${build.stdout}\n${build.stderr}`;
            const lines = errorLines(log, source);
            const culprits = remaining.filter((_, i) => lines.some(line => line >= program.spans[i]![0] && line <= program.spans[i]![1]));
            if (culprits.length)
            {
                for (const test of culprits)
                    this.record(test, 'compile-error', firstError(log));
                remaining = remaining.filter(test => !culprits.includes(test));
                continue;
            }
            if (remaining.length === 1)
            {
                this.record(remaining[0]!, 'compile-error', build.timedOut ? 'compile timed out' : firstError(log));
                return [];
            }
            const half = Math.ceil(remaining.length / 2);
            return [...await this.build(remaining.slice(0, half)), ...await this.build(remaining.slice(half))];
        }
        return [];
    }

    async run({ dir, executable, tests }: { dir: string; executable: string; tests: TestFile[] })
    {
        try
        {
            let start = 0;
            while (start < tests.length)
            {
                const execution = await execute(executable, [String(start)], dir, 10_000 + 2_000 * (tests.length - start));
                let started = -1;
                for (const line of execution.stderr.split('\n'))
                {
                    const s = line.match(/^S (\d+)$/);
                    if (s) { started = Number(s[1]); continue; }
                    const r = line.match(/^R (\d+) (pass|fail)\s?(.*)$/);
                    if (r) this.record(tests[Number(r[1])]!, r[2] as Outcome, r[3] ?? '');
                }
                const unfinished = started >= 0 && !this.results.has(tests[started]!.file) ? started : -1;
                if (execution.ok || unfinished < 0)
                {
                    for (const test of tests.slice(start))
                        if (!this.results.has(test.file))
                            this.record(test, 'crash', 'no result printed');
                    return;
                }
                this.record(tests[unfinished]!, execution.timedOut ? 'timeout' : 'crash', execution.timedOut ? '' : firstError(execution.stderr));
                start = unfinished + 1;
            }
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
}

// ---------------------------------------------------------------------------------------------------------- report

function group(file: string): string
{
    const parts = file.split(path.sep);
    return parts.slice(0, Math.min(2, parts.length - 1)).join('/');
}

function report(results: Map<string, Result>, out: string, seconds: number, compiles: number)
{
    const outcomes: Outcome[] = ['pass', 'fail', 'compile-error', 'crash', 'timeout', 'skip'];
    const groups = new Map<string, Record<Outcome, number>>();
    const total = Object.fromEntries(outcomes.map(o => [o, 0])) as Record<Outcome, number>;
    for (const [file, result] of results)
    {
        const counts = groups.get(group(file)) ?? Object.fromEntries(outcomes.map(o => [o, 0])) as Record<Outcome, number>;
        counts[result.outcome]++;
        total[result.outcome]++;
        groups.set(group(file), counts);
    }
    const percent = (counts: Record<Outcome, number>) =>
    {
        const run = outcomes.filter(o => o !== 'skip').reduce((sum, o) => sum + counts[o], 0);
        return run ? `${(100 * counts.pass / run).toFixed(1)}%` : '-';
    };
    const row = (name: string, counts: Record<Outcome, number>) => `| ${name} | ${percent(counts)} | ${outcomes.map(o => counts[o]).join(' | ')} |`;
    const reasons = new Map<string, number>();
    for (const result of results.values())
        if (result.outcome === 'skip' || result.outcome === 'compile-error')
        {
            const key = `${result.outcome}: ${result.detail.replace(/\s\/\S+:\d+:\d+/g, '').replace(/'[^']*'|"[^"]*"/g, '…').slice(0, 120)}`;
            reasons.set(key, (reasons.get(key) ?? 0) + 1);
        }

    const markdown = [
        `# test262 results`,
        '',
        `${new Date().toISOString().slice(0, 10)}, ${results.size} tests, ${compiles} compiles, ${Math.round(seconds)} s. Score = pass / (tests run, i.e. not skipped).`,
        '',
        `| Directory | Score | ${outcomes.join(' | ')} |`,
        `|---|---|${outcomes.map(() => '---').join('|')}|`,
        ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, counts]) => row(name, counts)),
        row('**total**', total),
        '',
        '## Most common skip and compile-error reasons',
        '',
        ...[...reasons].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([reason, count]) => `- ${count} × ${reason}`),
        '',
    ].join('\n');

    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'summary.md'), markdown);
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(Object.fromEntries([...results].sort(([a], [b]) => a.localeCompare(b))), null, 1));
    console.log(markdown);
    console.log(`written to ${out}`);
}

// ---------------------------------------------------------------------------------------------------------- main

async function main()
{
    const options = parseArgs(process.argv.slice(2));
    const began = Date.now();
    const runner = new Runner(process.arch);
    const runnable: TestFile[] = [];
    for (const file of [...new Set(options.paths.flatMap(collect))])
    {
        const source = fs.readFileSync(path.join(suiteRoot, file), 'utf8');
        const meta = metadata(source);
        const reason = skipReason(meta);
        const test: TestFile = { file, body: adapt(source), throws: meta.negative?.type };
        if (reason)
            runner.record(test, 'skip', reason);
        else
            runnable.push(test);
    }
    console.log(`${runner.results.size + runnable.length} tests, ${runnable.length} to run in batches of ${options.batch}, ${options.jobs} at a time`);

    const batches: TestFile[][] = [];
    for (let i = 0; i < runnable.length; i += options.batch)
        batches.push(runnable.slice(i, i + options.batch));
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: options.jobs }, async () =>
    {
        while (next < batches.length)
        {
            const batch = batches[next++]!;
            for (const built of await runner.build(batch))
                await runner.run(built);
            done++;
            const passed = [...runner.results.values()].filter(r => r.outcome === 'pass').length;
            console.log(`batch ${done}/${batches.length}, ${passed} passed so far, ${Math.round((Date.now() - began) / 1000)} s`);
        }
    }));
    report(runner.results, options.out, (Date.now() - began) / 1000, runner.compiles);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
