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
        assert.match(output, /^define i32 @lib_twice\(/m);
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

const main = (imports: string, body: string): string => `
${imports}
import { printf } from 'std:libc';
export function main(): i32
{
${body}
    return 0 as i32;
}
`;

describe('re-exported bindings', () =>
{
    const lib = `
export const triple = (x: i32): i32 => x * (3 as i32);
export const base = 40;
`;
    const body = `    printf("%d %d\\n", triple(5 as i32), triple(2 as i32));
    console.log(base + 2);`;

    it('calls an arrow and reads a number through `export { .. } from`', () =>
    {
        const output = run({
            'lib.tsn': lib,
            'barrel.tsn': `export { triple, base } from './lib';`,
            'main.tsn': main(`import { triple, base } from './barrel';`, body),
        });
        assert.equal(output, '15 6\n42\n');
    });

    it('calls an arrow and reads a number through `export * from`, twice over', () =>
    {
        const output = run({
            'lib.tsn': lib,
            'inner.tsn': `export * from './lib';`,
            'barrel.tsn': `export * from './inner';`,
            'main.tsn': main(`import { triple, base } from './barrel';`, body),
        });
        assert.equal(output, '15 6\n42\n');
    });
});

describe('`export { g as h }`', () =>
{
    it('is imported under its new name: a function, an arrow and a number', () =>
    {
        const output = run({
            'lib.tsn': `
function twice(x: i32): i32 { return x * (2 as i32); }
const thrice = (x: i32): i32 => x * (3 as i32);
const base = 40;
export { twice as double, thrice as triple, base as forty };
`,
            'main.tsn': main(`import { double, triple, forty as n } from './lib';`, `    printf("%d %d\\n", double(5 as i32), triple(5 as i32));
    console.log(n + 2);`),
        });
        assert.equal(output, '10 15\n42\n');
    });
});

describe('`export default`', () =>
{
    it('exports a local function by name', () =>
    {
        const output = run({
            'lib.tsn': `
function twice(x: i32): i32 { return x * (2 as i32); }
export default twice;
`,
            'main.tsn': main(`import double from './lib';`, `    printf("%d\\n", double(21 as i32));`),
        });
        assert.equal(output, '42\n');
    });

    it('takes a function declared with it, an arrow, and a name of the importer\'s choosing', () =>
    {
        const output = run({
            'declared.tsn': `export default function twice(x: i32): i32 { return x * (2 as i32); }`,
            'arrow.tsn': `
const thrice = (x: i32): i32 => x * (3 as i32);
export default thrice;
export const other = 1;
`,
            'main.tsn': main(`import double from './declared';
import triple, { other } from './arrow';`, `    printf("%d %d\\n", double(5 as i32), triple(5 as i32));
    console.log(other);`),
        });
        assert.equal(output, '10 15\n1\n');
    });

    it('is passed on by other modules, under its own name and others', () =>
    {
        const output = run({
            'lib.tsn': `
function twice(x: i32): i32 { return x * (2 as i32); }
export const base = 40;
export default twice;
`,
            'named.tsn': `export { default as double, base as forty } from './lib';`,
            'barrel.tsn': `export * from './named';`,
            'again.tsn': `export { double as default } from './barrel';`,
            'main.tsn': main(`import { double, forty } from './barrel';
import times from './again';`, `    printf("%d %d\\n", double(5 as i32), times(6 as i32));
    console.log(forty + 2);`),
        });
        assert.equal(output, '10 12\n42\n');
    });
});

describe('a name exported twice over', () =>
{
    it('keeps its own and takes the other, inside an import cycle too', () =>
    {
        const output = run({
            'lib.tsn': `
import { three } from './main';
export function sum(x: i32): i32 { return x + three(); }
const next = (x: i32): i32 => x + (1 as i32);
export { sum as plus, next as after };
`,
            'main.tsn': `
import { sum, plus, after } from './lib';
import { printf } from 'std:libc';
export function three(): i32 { return 3 as i32; }
export function main(): i32
{
    printf("%d %d %d\\n", sum(1 as i32), plus(2 as i32), after(4 as i32));
    return 0 as i32;
}
`,
        });
        assert.equal(output, '4 5 5\n');
    });
});

describe('a renamed `export function`', () =>
{
    it('is listed under other names, passed on under its own and renamed by a barrel', () =>
    {
        const output = run({
            'lib.tsn': `
export function twice(x: i32): i32 { return x * (2 as i32); }
export { twice as double };
`,
            'barrel.tsn': `export { twice as again, double } from './lib';`,
            'main.tsn': main(`import { twice, double } from './lib';
import { again, double as other } from './barrel';`, `    printf("%d %d %d %d\\n", twice(1 as i32), double(2 as i32), again(3 as i32), other(4 as i32));`),
        });
        assert.equal(output, '2 4 6 8\n');
    });
});

describe('`export default function` with the JavaScript target', () =>
{
    it('keeps the function and its default export', () =>
    {
        const output = inDirectory({ 'lib.tsn': `export default function twice(x: i32): i32 { return x * (2 as i32); }` }, dir =>
        {
            const file = path.join(dir, 'lib.mjs');
            compile([path.join(dir, 'lib.tsn'), '-t', 'compiler/javascript', '-o', file]);
            return fs.readFileSync(file, 'utf8');
        });
        assert.match(output, /^export default function twice\(x\) \{$/m);
    });
});

describe('a listed function and an importer\'s own of the same name', () =>
{
    it('stay two functions', () =>
    {
        const output = run({
            'lib.tsn': `
function g(): i32 { return 1 as i32; }
export { g as h };
export default g;
`,
            'main.tsn': `
import one, { h } from './lib';
import { printf } from 'std:libc';
function g(): i32 { return 2 as i32; }
export function main(): i32
{
    printf("%d %d %d\\n", h(), one(), g());
    return 0 as i32;
}
`,
        });
        assert.equal(output, '1 1 2\n');
    });
});
