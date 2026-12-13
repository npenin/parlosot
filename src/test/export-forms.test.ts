/**
 * `export { f }` and `export const f = () => ..` are callable from an importing module.
 * Run with: pnpm build && node --enable-source-maps --test dist/test/export-forms.test.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

/** writes `files` to a directory of their own and calls `use` with it */
function inDirectory<T>(files: Record<string, string>, use: (dir: string) => T): T
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-forms-'));
    try
    {
        for (const [name, source] of Object.entries(files))
            fs.writeFileSync(path.join(dir, name), source);
        return use(dir);
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function compile(args: string[]): void
{
    const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), ...args, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`.slice(-3000));
}

/** compiles `main.tsn` with what it imports to an executable, runs it and returns what it printed */
function run(files: Record<string, string>): string
{
    return inDirectory(files, dir =>
    {
        const executable = path.join(dir, 'out');
        compile([path.join(dir, 'main.tsn'), '--arch', arch, '-o', executable]);
        const result = spawnSync(executable, { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    });
}

/** the LLVM IR of one module */
function ir(source: string): string
{
    return inDirectory({ 'lib.tsn': source }, dir =>
    {
        const output = path.join(dir, 'lib.ll');
        compile([path.join(dir, 'lib.tsn'), '-o', output]);
        return fs.readFileSync(output, 'utf8');
    });
}

const listed = `
function twice(x: i32): i32 { return x * (2 as i32); }
const thrice = (x: i32): i32 => x * (3 as i32);
const base = 40;
function hidden(): i32 { return 1 as i32; }
export { twice, thrice, base };
export function callHidden(): i32 { return hidden(); }
`;

describe('`export { f }`', () =>
{
    it('gives the listed declarations external linkage, and only them', () =>
    {
        const output = ir(listed);
        assert.match(output, /^define i32 @twice\(/m);
        assert.match(output, /^@thrice = global /m);
        assert.match(output, /^@base = global /m);
        assert.match(output, /^define internal i32 @hidden\(/m);
    });

    it('makes a function, an arrow and a number usable from an importing module', () =>
    {
        const output = run({
            'lib.tsn': listed,
            'main.tsn': `
import { twice, thrice, base, callHidden } from './lib';
import { printf } from 'std:libc';
export function main(): i32
{
    printf("%d %d %d\\n", twice(5 as i32), thrice(5 as i32), callHidden());
    console.log(base + 2);
    return 0 as i32;
}
`,
        });
        assert.equal(output, '10 15 1\n42\n');
    });

    it('takes a list written before the declarations', () =>
    {
        const output = run({
            'lib.tsn': `
export { twice };
function twice(x: i32): i32 { return x * (2 as i32); }
`,
            'main.tsn': `
import { twice } from './lib';
import { printf } from 'std:libc';
export function main(): i32
{
    printf("%d\\n", twice(21 as i32));
    return 0 as i32;
}
`,
        });
        assert.equal(output, '42\n');
    });

    it('works inside an import cycle', () =>
    {
        const output = run({
            'lib.tsn': `
import { three } from './main';
function sum(x: i32): i32 { return x + three(); }
const next = (x: i32): i32 => x + (1 as i32);
export { sum, next };
`,
            'main.tsn': `
import { sum, next } from './lib';
import { printf } from 'std:libc';
export function three(): i32 { return 3 as i32; }
export function main(): i32
{
    printf("%d %d\\n", sum(4 as i32), next(4 as i32));
    return 0 as i32;
}
`,
        });
        assert.equal(output, '7 5\n');
    });
});

describe('`export const f = () => ..`', () =>
{
    it('is callable from an importing module, with what it captures, under an alias and as a value', () =>
    {
        const output = run({
            'lib.tsn': `
const k: i32 = 10 as i32;
function adder(n: i32): (x: i32) => i32 { return (x: i32): i32 => x + n; }
export const addK = (x: i32): i32 => x + k;
export const addHundred = adder(100 as i32);
export const double = (x: number) => x * 2;
export let calls = 0;
export const count = () => { calls = calls + 1; };
`,
            'main.tsn': `
import { addK, addHundred as add, double, count, calls } from './lib';
import { printf } from 'std:libc';
function apply(f: (x: i32) => i32): i32 { return f(1 as i32); }
export function main(): i32
{
    printf("%d %d %d\\n", addK(5 as i32), add(5 as i32), apply(addK));
    console.log(double(4));
    count();
    count();
    console.log(calls);
    return 0 as i32;
}
`,
        });
        assert.equal(output, '15 105 11\n8\n2\n');
    });
});
