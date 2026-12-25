import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changesBuiltinPrototype, programEntry, runProgram, type Execution } from './test262/execution.js';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** what a test of a fake batch program does when the program reaches it */
type Behaviour =
    | 'pass'
    /** dies or hangs inside the test */
    | 'crash' | 'hang'
    /** passes, then the program dies before the next test starts */
    | 'pass-then-die'
    /** passes, but leaves the process so that the test after it dies */
    | 'corrupt'
    /** `fail` with this message */
    | { fail: string };

/** a batch program as `generate` writes it: `S i`, the test, `R i ...`, from `start` on */
function program(tests: Behaviour[], dies: { beforeAnyTest?: boolean } = {})
{
    const starts: number[] = [];
    const execute = async (start: number): Promise<Execution> =>
    {
        starts.push(start);
        const lines: string[] = [];
        const end = (ok: boolean, timedOut = false) => ({ ok, timedOut, stdout: '', stderr: lines.join('\n') + '\n' });
        if (dies.beforeAnyTest)
            return end(false);
        let corrupted = false;
        for (let i = start; i < tests.length; i++)
        {
            const test = tests[i]!;
            lines.push(`S ${i}`);
            if (corrupted || test === 'crash')
                return end(false);
            if (test === 'hang')
                return end(false, true);
            lines.push(typeof test === 'object' ? `R ${i} fail ${test.fail}` : `R ${i} pass`);
            corrupted = test === 'corrupt';
            if (test === 'pass-then-die')
                return end(false);
        }
        return end(true);
    };
    return { execute, starts };
}

const run = async (tests: Behaviour[], dies?: { beforeAnyTest?: boolean }) =>
{
    const { execute, starts } = program(tests, dies);
    const reports = await runProgram(tests.length, execute, () => 'died');
    return { outcomes: reports.map(report => report?.outcome), reports, starts };
};

describe('test262 runner: a batch program that dies', () =>
{
    it('runs the tests after a death between two tests', async () =>
    {
        const { outcomes } = await run(['pass', 'pass-then-die', 'pass', { fail: 'no' }]);
        assert.deepEqual(outcomes, ['pass', 'pass', 'pass', 'fail']);
    });

    it('records the test that crashes or hangs, and runs the others', async () =>
    {
        const { outcomes } = await run(['pass', 'crash', 'pass', 'hang', 'pass']);
        assert.deepEqual(outcomes, ['pass', 'crash', 'pass', 'timeout', 'pass']);
    });

    it('runs a test again in a fresh process before blaming it: an earlier test may have caused its crash', async () =>
    {
        const { outcomes, starts } = await run(['pass', 'corrupt', 'pass', 'pass']);
        assert.deepEqual(outcomes, ['pass', 'pass', 'pass', 'pass']);
        assert.deepEqual(starts, [0, 2]);
    });

    it('leaves a test to be run alone when the program dies before reaching it', async () =>
    {
        const { outcomes } = await run(['pass', 'pass'], { beforeAnyTest: true });
        assert.deepEqual(outcomes, [undefined, undefined]);
    });

    it('records a crash when a program of one test dies before reaching it', async () =>
    {
        const { outcomes } = await run(['pass'], { beforeAnyTest: true });
        assert.deepEqual(outcomes, ['crash']);
    });

    it('reads a failure message that holds \\r, U+2028 or U+2029', async () =>
    {
        const { reports, starts } = await run([{ fail: 'a\rb\u2028c\u2029d' }, 'pass']);
        assert.deepEqual(reports, [{ outcome: 'fail', detail: 'a b c d' }, { outcome: 'pass', detail: '' }]);
        assert.deepEqual(starts, [0]);
    });
});

describe('test262 runner: the batch program', () =>
{
    it('starts at the test whose index it is given', () =>
    {
        const dir = mkdtempSync(join(root, 'tmp-test262-entry-'));
        try
        {
            const source = join(dir, 'main.tsn');
            const executable = join(dir, 'program');
            writeFileSync(source, [...[0, 1, 2].map(i => `function __run${i}(): void { console.error("S ${i}"); }`), ...programEntry(3), ''].join('\n'));
            const build = spawnSync(process.execPath, [join(root, 'dist/cli.js'), source, '--arch', process.arch, '-o', executable, '-c', join(root, 'compiler.config.json')], { cwd: root, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stderr);
            assert.equal(spawnSync(executable, ['2'], { encoding: 'utf8' }).stderr, 'S 2\n');
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('test262 runner: a test that changes the prototype of a built-in', () =>
{
    it('is told from one that only reads it', () =>
    {
        for (const body of ['Array.prototype[1] = 2;', 'Object.prototype.x=1', 'Array.prototype = {};', 'Object.defineProperty(Object.prototype, "length", {});',
            'Object.defineProperties(Array.prototype, {});', 'TypeError.prototype.name = "x";'])
            assert.equal(changesBuiltinPrototype(body), true, body);
        for (const body of ['Array.prototype.map.call(o, f)', 'Array.prototype.x === 1', 'C.prototype.x = 1;', 'Object.defineProperty(o, "x", { value: Array.prototype });'])
            assert.equal(changesBuiltinPrototype(body), false, body);
    });

    it('ends the program, and the tests after it run in a new one', async () =>
    {
        assert.match(programEntry(2, new Set([0])).join('\n'), /__run0\(\); process\.exit\(0\);[^]*if \(start <= 1\) __run1\(\);/);
        const starts: number[] = [];
        const reports = await runProgram(2, async start =>
        {
            starts.push(start);
            return { ok: true, timedOut: false, stdout: '', stderr: `S ${start}\nR ${start} pass\n` };
        }, () => 'died');
        assert.deepEqual([starts, reports.map(report => report?.outcome)], [[0, 1], ['pass', 'pass']]);
    });
});
