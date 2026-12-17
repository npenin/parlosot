/**
 * The exit codes of the CLI. The driver returns them and sets `process.exitCode` (`process.exit` can deadlock Node), so
 * these also check that nothing keeps a finished process running.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/cli-exit-code.test.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const cli = path.resolve(here, '../cli.js');
const hasToolchain = spawnSync('llc', ['--version']).status === 0 && spawnSync('clang', ['--version']).status === 0;

let dir: string;
const file = (name: string) => path.join(dir, name);

before(() =>
{
    dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-cli-exit-'));
    fs.writeFileSync(file('ok.tsn'), 'function main(): i32 { return 0 as i32; }\n');
    fs.writeFileSync(file('fails.tsn'), 'function main(): i32 { return 3 as i32; }\n');
    fs.writeFileSync(file('rejected.tsn'), 'function main(): i32 { return missing; }\n');
    fs.writeFileSync(file('a.tsn'), "import { b } from './b.js';\nexport function a(): i32 { return b(); }\n");
    fs.writeFileSync(file('b.tsn'), "import { a } from './a.js';\nexport function b(): i32 { return a(); }\n");
});
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function run(args: string[], input?: string): { status: number | null, output: string }
{
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: repoRoot, input, timeout: 120_000 });
    return { status: result.status, output: (result.stdout ?? '') + (result.stderr ?? '') };
}

function exits(code: number, args: string[], input?: string): string
{
    const { status, output } = run(args, input);
    assert.equal(status, code, output);
    return output;
}

const job = (name: string) => JSON.stringify([file(name), '-o', file(`${name}.ll`)]);

describe('CLI exit codes', () =>
{
    it('is 0 for a compiled program and 1 for a rejected or a missing one', () =>
    {
        exits(0, [file('ok.tsn'), '-o', file('ok.ll')]);
        exits(1, [file('rejected.tsn'), '-o', file('rejected.ll')]);
        exits(1, [file('nowhere.tsn')]);
    });

    it('is 0 for --help and 1 for arguments it does not take, and compiles nothing after them', () =>
    {
        for (const [code, args] of [[0, ['--help']], [1, ['-t', 'nothing']], [1, ['--arch', 'mips']], [1, ['--runtime', 'none']], [1, ['-p', 'all']], [1, ['--arch', 'wasm32']]] as const)
            assert.doesNotMatch(exits(code, [...args, file('ok.tsn')]), /Starting compilation/);
    });

    it('says with --import-tree whether there is a cycle', () =>
    {
        exits(0, ['--import-tree', file('ok.tsn')]);
        exits(1, ['--import-tree', file('a.tsn')]);
        exits(1, ['--import-tree']);
    });

    it('is 1 for a batch with a rejected program, from a file or from standard input', () =>
    {
        fs.writeFileSync(file('good.jsonl'), `${job('ok.tsn')}\n`);
        fs.writeFileSync(file('bad.jsonl'), `${job('rejected.tsn')}\n${job('ok.tsn')}\n`);
        exits(0, ['--batch', file('good.jsonl')]);
        assert.match(exits(1, ['--batch', file('bad.jsonl')]), /"job":1.*"success":true/);
        exits(0, ['--batch', '-'], `${job('ok.tsn')}\n`);
        exits(1, ['--batch', '-'], `${job('rejected.tsn')}\n`);
    });

    it('is 1 for -r of a program that does not exit with 0', { skip: !hasToolchain && 'needs llc and clang' }, () =>
    {
        exits(0, [file('ok.tsn'), '-r', '-o', file('ok')]);
        assert.match(exits(1, [file('fails.tsn'), '-r', '-o', file('fails')]), /Command failed with code 3/);
    });
});
