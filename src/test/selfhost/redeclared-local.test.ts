/**
 * A local declared with the name of a parameter is a diagnostic ("Cannot redeclare ..."), not
 * invalid LLVM IR (`multiple definition of local value named 'text'`). A name that shadows one of an outer scope stays legal.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/redeclared-local.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function compile(source: string): { status: number | null; text: string }
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-run-'));
    try
    {
        const file = path.join(dir, 'main.tsn');
        fs.writeFileSync(file, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '--arch', 'arm64', '-o', path.join(dir, 'out'), '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        return { status: build.status, text: build.stdout + build.stderr };
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('redeclared names', () =>
{
    it('a local with the name of a parameter is reported', () =>
    {
        const result = compile(`import { puts } from 'std:libc';
function f(text: string): string
{
    const text = 'x';
    return text;
}
export function main(): i32
{
    puts(f('a'));
    return 0 as i32;
}
`);
        assert.notStrictEqual(result.status, 0);
        assert.match(result.text, /Cannot redeclare .*'?text'?/);
        assert.doesNotMatch(result.text, /multiple definition of local value/);
    });

    it('a name that shadows one of an outer scope is fine', () =>
    {
        const output = runProgram(`'use native';
import { puts } from 'std:libc';
function f(text: string): string
{
    let result = text;
    if (text.length > 0)
    {
        const text = 'inner';
        result = result + text;
    }
    for (let i = 0; i < 2; i++)
    {
        const text = 'loop' + i;
        result = result + text;
    }
    return result + text;
}
export function main(): i32
{
    puts(f('a'));
    return 0 as i32;
}
`);
        assert.strictEqual(output.trim(), 'ainnerloop0loop1a');
    });
});
