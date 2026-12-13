/**
 * A `this:` annotation is a type-only declaration, as in TypeScript: it is not a parameter.
 * Run with: pnpm build && node --enable-source-maps --test dist/test/this-parameter.test.js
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
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-this-parameter-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** compiles the program to a native executable and returns what it prints */
function run(source: string): string
{
    const input = path.join(dir, 'input.tsn');
    const out = path.join(dir, 'out');
    fs.writeFileSync(input, source);
    fs.rmSync(out, { force: true });
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const build = spawnSync(process.execPath, [cli, input, '-o', out, '--arch', arch], { encoding: 'utf8', cwd: repoRoot });
    assert.equal(build.status, 0, (build.stdout ?? '') + (build.stderr ?? ''));
    const result = spawnSync(out, { encoding: 'utf8' });
    assert.equal(result.status, 0, `exit ${result.status ?? result.signal}: ${result.stdout}`);
    return result.stdout;
}

const program = (body: string) => `import { printf } from 'std:libc';

${body}
`;

describe('this: parameter', { skip: !hasToolchain }, () =>
{
    it('does not shift the arguments of a function expression or declaration', () =>
    {
        assert.equal(run(program(`export function main(): i32
{
    const f = function (this: any, a: number, b: number) { return a * 10 + b; };
    function g(this: any, a: number, b: number) { return a * 10 + b; }
    printf("%g %g\\n", f(1, 2), g(3, 4));
    return 0 as i32;
}`)), '12 34\n');
    });

    it('does not shift the arguments of a method', () =>
    {
        assert.equal(run(program(`class P
{
    base: number = 100;
    m(this: P, a: number) { return this.base + a; }
    static s(this: any, a: number) { return a; }
}

export function main(): i32
{
    const o = { n(this: any, a: number) { return a; } };
    printf("%g %g %g\\n", new P().m(4), P.s(5), o.n(6));
    return 0 as i32;
}`)), '104 5 6\n');
    });

    it('is not a parameter of a function type or of an interface method', () =>
    {
        assert.equal(run(program(`interface M { m(this: M, a: number): number; }
class Impl implements M { m(a: number) { return a + 1; } }

function viaInterface(value: M): number { return value.m(7); }

export function main(): i32
{
    const h: (this: any, a: number) => number = (a) => a;
    printf("%g %g\\n", h(6), viaInterface(new Impl()));
    return 0 as i32;
}`)), '6 8\n');
    });
});
