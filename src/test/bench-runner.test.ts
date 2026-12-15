import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const runner = join(root, 'samples/bench/run.mjs');
const program = 'export function main(): i32\n{\n    console.log(6 * 7);\n    return 0 as i32;\n}\n';

function run(directory: string, ...names: string[])
{
    return spawnSync(process.execPath, [runner, '--dir', directory, '--engines', 'node', '--runs', '1', ...names], { encoding: 'utf8' });
}

describe('samples/bench/run.mjs', () =>
{
    it('accepts a workload whose output is the expected checksum, and fails one whose output is not', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'bench-runner-'));
        try
        {
            writeFileSync(join(dir, 'good.tsn'), program);
            writeFileSync(join(dir, 'good.expected'), '42\n');
            writeFileSync(join(dir, 'bad.tsn'), program);
            writeFileSync(join(dir, 'bad.expected'), '41\n');
            const good = run(dir, 'good');
            assert.strictEqual(good.status, 0, good.stdout + good.stderr);
            assert.match(good.stdout, /good/);
            assert.doesNotMatch(good.stdout, /mismatch/);
            const bad = run(dir, 'bad');
            assert.strictEqual(bad.status, 1, bad.stdout + bad.stderr);
            assert.match(bad.stdout, /checksum mismatch \(expected "41", got "42"\)/);
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails a workload that does not run', () =>
    {
        const dir = mkdtempSync(join(tmpdir(), 'bench-runner-'));
        try
        {
            writeFileSync(join(dir, 'broken.tsn'), 'export function main(): i32\n{\n    throw new Error("no");\n}\n');
            const result = run(dir);
            assert.strictEqual(result.status, 1, result.stdout + result.stderr);
            assert.match(result.stdout, /run failed/);
        }
        finally
        {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
