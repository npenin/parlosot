/**
 * Owned plain (`JSObject`) classes (OwnershipExtension, stage 5e).
 * Run with: pnpm build && node --enable-source-maps --test dist/test/ownership-plain.test.js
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
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-plain-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const prelude = `import { puts } from 'std:libc';
owned class Item { n: i32; constructor() { this.n = 1 as i32; } public get(): i32 { return this.n; } }
owned class Holder { item: Item; constructor() { this.item = new Item(); } public drop(): void { puts("drop"); } }
owned native class Cell { n: i32; }
owned class Wraps { cell: Cell; constructor() { this.cell = new Cell(); } }
owned native class Shell { item: Item; }
owned class Copyable { n: i32; constructor() { this.n = 4 as i32; } public clone(): Copyable { return new Copyable(); } }
`;
const main = 'function main(): i32 { return 0 as i32; }\n';

function build(source: string, ...args: string[]): { ok: boolean, output: string, out: string }
{
    const input = path.join(dir, 'input.tsn');
    const out = path.join(dir, 'out');
    fs.writeFileSync(input, source);
    fs.rmSync(out, { force: true });
    const result = spawnSync(process.execPath, [cli, input, '-o', out, ...args], { encoding: 'utf8', cwd: repoRoot });
    return { ok: result.status === 0, output: (result.stdout ?? '') + (result.stderr ?? ''), out };
}

const owned = (body: string) => `${prelude}owned function f(): i32\n{\n${body}\n}\n${main}`;

function compile(source: string, name = 'f'): string
{
    const result = build(source);
    assert.ok(result.ok, result.output);
    const ir = new RegExp(`define [^\\n]*@${name.replace('.', '\\.')}\\([\\s\\S]*?\\n}`).exec(fs.readFileSync(result.out, 'utf8'))?.[0];
    assert.ok(ir, `no @${name} in the output`);
    return ir;
}

function rejects(source: string, message: RegExp): void
{
    const result = build(source);
    assert.ok(!result.ok, 'expected a compile error');
    assert.match(result.output, message);
}

const calls = (ir: string, name: string) => ir.split(`call void @${name}(`).length - 1;

describe('owned plain classes', () =>
{
    it('releases a local, once whoever it was moved to', () =>
    {
        assert.equal(calls(compile(owned('let a = new Item(); return a.get();')), 'Item.__drop'), 1);
        assert.equal(calls(compile(owned('let a = new Item(); let b = move a; return b.n;')), 'Item.__drop'), 2);
    });

    it('releases the property tables, never with a bare free', () =>
    {
        const ir = compile(owned('let a = new Item(); return a.n;'), 'Item.__drop');
        assert.equal(calls(ir, 'JSObject.release'), 1, ir);
        assert.equal(calls(ir, 'free'), 0, ir);
    });

    it('runs drop(), destroys the owned fields, then releases', () =>
    {
        const ir = compile(owned('let h = new Holder(); return h.item.n;'), 'Holder.__drop');
        assert.match(ir, /@Holder\.drop\([\s\S]*@Item\.__drop\([\s\S]*@JSObject\.release\(/);
    });

    it('empties a local moved into an array, so that its release does nothing', () =>
        assert.match(compile(owned('let a = new Copyable(); let l = [a]; return 0 as i32;')), /store %class\.JSObject\* null[\s\S]*@Copyable\.__drop\(/));

    for (const [what, body, message] of [
        ['using a moved instance', 'let a = new Item(); let b = move a; return a.n;', /moved value 'a'/],
        ['a use after an array took it', 'let a = new Holder(); let l = [a]; let b = a; return 0 as i32;', /moved value 'a'/],
        ['cloning without a clone()', 'let a = new Item(); let b = clone a; return b.n;', /a plain class needs a 'clone\(\)'/],
        // the type checker's refusals, which keep objects out of places no destructor knows of
        ['a dynamic write', 'let a = new Item(); a[0 as i32] = new Item(); return a.n;', /./],
        ['an undeclared property', 'let a = new Item(); a.other = new Item(); return a.n;', /cannot access other/],
        ['a prototype change', 'Item.prototype = new Item(); return 0 as i32;', /cannot access prototype/],
    ] as const)
        it(`rejects ${what}`, () => rejects(owned(body), message));

    it('is closed to code that is not owned', () =>
        rejects(`${prelude}function g(): i32 { let a = new Item(); return a.n; }\n${main}`, /'Item' is an owned class/));
});

describe('owned plain classes, native run', { skip: !hasToolchain }, () =>
{
    it('runs drops, owned fields of either kind and clone()', () =>
    {
        const result = build(`${prelude}owned function kept(): Copyable[] { let a = new Copyable(); return [a]; }
owned function f(): i32
{
    let list = kept();
    let a = new Item();
    let h = new Holder();
    h.item = new Item();
    let w = new Wraps();
    w.cell = new Cell();
    let s = new Shell();
    s.item = new Item();
    let c = new Copyable();
    let d = clone c;
    return a.get() + h.item.n + d.n + c.n + list[0 as i32].n;
}
owned function main(): i32 { let i: i32 = 0 as i32; while (i < (200 as i32)) { f(); i = i + (1 as i32); } return f(); }
`, '--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
        assert.ok(result.ok, result.output);
        const run = spawnSync(result.out, { encoding: 'utf8' });
        assert.equal(run.status, 14, run.stderr);
        assert.equal(run.stdout, 'drop\n'.repeat(201));
    });
});
