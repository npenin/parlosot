/**
 * Only owned code uses owned code, and owned values stay with it (OwnershipExtension, stage 5a).
 * Run with: pnpm build && node --enable-source-maps --test dist/test/ownership-boundary.test.js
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

let dir: string;
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-boundary-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const prelude = `import { puts, strlen } from 'std:libc';
native class Vec { x: i32; }
owned copy native class Pair { x: i32; }
owned native class Box { n: i32; public get(): i32 { return this.n; } }
class Foo { public owned run(): i32 { return 1 as i32; } public walk(): i32 { return 2 as i32; } }
owned function helper(): i32 { return 1 as i32; }
function plain(v: Vec): i32 { return v.x; }
function copied(p: Pair): i32 { return p.x; }
function id(n: i32): i32 { return n; }
`;
const main = 'function main(): i32 { return 0 as i32; }\n';

function build(source: string): { ok: boolean, output: string }
{
    const input = path.join(dir, 'input.tsn');
    fs.writeFileSync(input, source);
    const result = spawnSync(process.execPath, [cli, input, '-o', path.join(dir, 'out.ll')], { encoding: 'utf8', cwd: repoRoot });
    return { ok: result.status === 0, output: (result.stdout ?? '') + (result.stderr ?? '') };
}

function accepts(source: string): void
{
    const result = build(source);
    assert.ok(result.ok, result.output);
}

function rejects(source: string, message: RegExp): void
{
    const result = build(source);
    assert.ok(!result.ok, 'expected a compile error');
    assert.match(result.output, message);
}

describe('code that is not owned', () =>
{
    for (const [what, code, message] of [
        ['calling an owned function', 'function f(): i32 { return helper(); }', /'helper' is owned: only owned code can use it/],
        ['keeping an owned function as a value', 'function f(): i32 { let g = helper; return 0 as i32; }', /'helper' is owned/],
        ['calling an owned function from a block of main', 'function f(n: i32): i32 { if (n > (0 as i32)) { return helper(); } return n; }', /'helper' is owned/],
        ['creating an instance of an owned class', 'function f(): i32 { let b = new Box(); return 0 as i32; }', /'Box' is an owned class: only owned code can create one/],
        ['calling a method of an owned class', 'function f(b: Box): i32 { return b.get(); }', /'Box\.get' is owned: only owned code can call it/],
        ['calling an owned method on a parameter', 'function f(a: Foo): i32 { return a.run(); }', /'Foo\.run' is owned/],
        ['calling an owned method on a new instance', 'function f(): i32 { let a = new Foo(); return a.run(); }', /'Foo\.run' is owned/],
    ] as const)
        it(`rejects ${what}`, () => rejects(`${prelude}${code}\n${main}`, message));

    it('may call the other methods of a class with an owned one', () =>
        accepts(`${prelude}function f(a: Foo): i32 { return a.walk(); }\n${main}`));

    it('may use a name that only looks like an owned function', () =>
        accepts(`${prelude}function f(helper: i32): i32 { return helper; }\n${main}`));
});

describe('owned code', () =>
{
    for (const [what, code] of [
        ['calls owned code', 'owned function f(): i32 { let b = new Box(); let a = new Foo(); return helper() + b.get() + a.run(); }'],
        ['gives other functions numbers, fields and copies', 'owned function f(): i32 { let v = new Vec(); let p = new Pair(); return id(v.x) + copied(p) + p.x; }'],
        ['gives libc what is not owned', 'owned function f(): i32 { puts("a"); return 0 as i32; }'],
    ] as const)
        it(what, () => accepts(`${prelude}${code}\n${main}`));

    it('can be the entry point, exported or not', () =>
    {
        accepts(`${prelude}owned function main(): i32 { return helper(); }\n`);
        accepts(`${prelude}export owned function main(): i32 { return helper(); }\n`);
    });

    for (const [what, body, message] of [
        ['an owned value to another function', 'let v = new Vec(); return plain(v);', /'plain' is not owned: it cannot be given 'v'/],
        ['a moved value to another function', 'let v = new Vec(); return plain(move v);', /cannot be given 'v'/],
        ['a new instance to another function', 'return plain(new Vec());', /cannot be given a new 'Vec'/],
        ['an owned value to libc', 'let v = new Vec(); strlen(v); return 0 as i32;', /'strlen' is not owned/],
    ] as const)
        it(`cannot give ${what}`, () => rejects(`${prelude}owned function f(): i32 { ${body} }\n${main}`, message));
});
