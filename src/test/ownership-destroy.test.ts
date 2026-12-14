/**
 * Destructible classes: one owner, `drop()`, owned fields (OwnershipExtension, stage 5c).
 * Run with: pnpm build && node --enable-source-maps --test dist/test/ownership-destroy.test.js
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
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-destroy-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

// every destructor prints, so that a run shows what was destroyed, in which order
const prelude = `import { puts } from 'std:libc';
owned native class File
{
    id: i32;
    constructor(id: i32) { this.id = id; }
    public drop(): void { if (this.id == (1 as i32)) { puts("1"); } if (this.id == (2 as i32)) { puts("2"); } if (this.id == (3 as i32)) { puts("3"); } }
}
owned native class Box
{
    file: File;
    constructor(file: File) { this.file = file; }
    public drop(): void { puts("box"); }
    public put(f: File): void { this.file = f; }
    public peek(): borrow(this) readonly File { return borrow readonly this.file; }
}
native class Plain { file: File; }
owned function make(n: i32): File { return new File(n); }
owned function eat(f: File): i32 { return f.id; }
owned function look(f: borrow readonly File): i32 { return f.id; }
function plain(n: i32): i32 { return n; }
`;

function build(source: string, ...args: string[]): { ok: boolean, output: string, out: string }
{
    const input = path.join(dir, 'input.tsn');
    const out = path.join(dir, 'out');
    fs.writeFileSync(input, source);
    fs.rmSync(out, { force: true });
    const result = spawnSync(process.execPath, [cli, input, '-o', out, ...args], { encoding: 'utf8', cwd: repoRoot });
    return { ok: result.status === 0, output: (result.stdout ?? '') + (result.stderr ?? ''), out };
}

const owned = (body: string) => `${prelude}owned function f(n: i32): i32\n{\n${body}\n}\nowned function main(): i32 { return 0 as i32; }\n`;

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

const one = /has exactly one owner/;

describe('destructible values keep one owner', () =>
{
    for (const [what, body] of [
        ['moves between locals, parameters and results', 'let a = make(n); let b = move a; let c = n > (0 as i32) ? move b : make(n); return eat(c);'],
        ['borrows of the value and of its fields', 'let b = new Box(make(n)); let r = borrow readonly b.file; return look(r) + look(borrow readonly b.file) + b.file.id + b.peek().id;'],
        ['an owned value put in a field', 'let b = new Box(make(n)); let a = make(n); b.put(a); b.file = make(n); return b.file.id;'],
        ['a comparison with an owned field', 'let b = new Box(make(n)); if (b.file == b.file) { return n; } return n;'],
        ['null, then a value', 'let a: File = null; a = make(n); return a.id;'],
    ] as const)
        it(`accepts ${what}`, () => accepts(owned(body)));

    for (const [what, body, message] of [
        ['an array that took it', 'let a = make(n); let l = [a]; return a.id;', /moved value 'a'/],
        ['an object holding it', 'let a = make(n); let o = { f: a }; return n;', one],
        ['a closure capturing it', 'let a = make(n); let g = (): i32 => a.id; return g();', one],
        ['a field of another class', 'let a = make(n); let p = new Plain(); p.file = a; return n;', one],
        ['a cast', 'let a = make(n); let p = a as ptr; return n;', one],
        ['a clone of a class with drop() and no clone()', 'let a = make(n); let b = clone a; return n;', /give it a 'clone\(\)'/],
        ['taking it out of a field', 'let b = new Box(make(n)); let a = b.file; return a.id;', /cannot be taken out of the field 'file': borrow it/],
        ['giving a field to an owner', 'let b = new Box(make(n)); return eat(b.file);', /cannot be taken out of the field/],
        ['giving a field to a borrow parameter without borrow', 'let b = new Box(make(n)); return look(b.file);', /cannot be taken out of the field/],
        ['a new value nobody holds', 'new File(n); return n;', /bind (it|this one) to a local first/],
        ['a result nobody holds', 'make(n); return n;', /bind this one to a local first/],
        ['a field read on a temporary', 'return make(n).id;', /bind this one to a local first/],
        ['calling drop() by hand', 'let a = make(n); a.drop(); return n;', /'drop\(\)' runs by itself/],
        ['a declaration without a value', 'let a: File; return n;', /needs a value where it is declared/],
        ['using a value after moving it into a field', 'let a = make(n); let b = new Box(a); return a.id;', /moved value 'a'/],
        ['a borrow of a field outliving its replacement', 'let b = new Box(make(n)); let r = borrow readonly b.file; b.file = make(n); return r.id;', /borrows 'b', which was changed/],
    ] as const)
        it(`rejects ${what}`, () => rejects(owned(body), message));

    for (const [what, fn, message] of [
        ['keeping a borrowed one', 'owned function g(f: borrow File): i32 { let l = [f]; return 0 as i32; }', /Cannot move out of a borrow/],
        ['returning a field', 'owned function g(b: borrow Box): File { return b.file; }', /cannot be taken out of the field/],
        ['a drop() with a parameter', 'owned native class Bad { n: i32; public drop(x: i32): void { } }', /must take no parameter/],
    ] as const)
        it(`rejects ${what}`, () => rejects(`${prelude}${fn}\nowned function main(): i32 { return 0 as i32; }\n`, message));

    it('leaves a class without drop() or owned fields as it was', () =>
        accepts(`native class V { n: i32; }\nowned function main(): i32 { let a = new V(); let l = [a]; return 0 as i32; }\n`));
});

describe('destruction, native run', { skip: !hasToolchain }, () =>
{
    function run(body: string): { status: number | null, lines: string }
    {
        const result = build(`${prelude}owned function main(): i32\n{\n${body}\n}\n`, '--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
        assert.ok(result.ok, result.output);
        const executed = spawnSync(result.out, { encoding: 'utf8' });
        return { status: executed.status, lines: executed.stdout.trim().replaceAll('\n', ' ') };
    }

    for (const [what, body, lines] of [
        ['at scope end, in reverse order', 'let a = make(1 as i32); let b = make(2 as i32); return 0 as i32;', '2 1'],
        ['in the callee that was given the value', 'let a = make(1 as i32); let n = eat(a); puts("after"); return 0 as i32;', '1 after'],
        ['on reassignment and early drop', 'let a = make(1 as i32); a = make(2 as i32); puts("-"); drop a; puts("-"); return 0 as i32;', '1 - 2 -'],
        ['once after a conditional move', 'let a = make(1 as i32); if (a.id == (1 as i32)) { let b = move a; } puts("-"); return 0 as i32;', '1 -'],
        ['owner first, then its field', 'let b = new Box(make(1 as i32)); return 0 as i32;', 'box 1'],
        ['the old value of a field that is replaced', 'let b = new Box(make(1 as i32)); b.put(make(2 as i32)); puts("-"); b.file = make(3 as i32); puts("-"); return 0 as i32;', '1 - 2 - box 3'],
        ['before an early return', 'let a = make(1 as i32); if (a.id == (1 as i32)) { return 0 as i32; } return 0 as i32;', '1'],
        ['a result passed straight on', 'let n = eat(make(3 as i32)); puts("after"); return 0 as i32;', '3 after'],
    ] as const)
        it(`destroys ${what}`, () => assert.deepEqual(run(body), { status: 0, lines }));

    it('destroys a field declared as a constructor parameter once', () =>
    {
        const result = build(`${prelude}owned native class Holder { constructor(public file: File) { } public drop(): void { puts("holder"); } }
owned function main(): i32 { let h = new Holder(make(1 as i32)); return 0 as i32; }
`, '--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
        assert.ok(result.ok, result.output);
        assert.equal(spawnSync(result.out, { encoding: 'utf8' }).stdout.trim(), 'holder\n1');
    });

    it('does not crash or leak a double free over many rounds', () =>
        assert.equal(run('let i: i32 = 0 as i32; while (i < (2000 as i32)) { let b = new Box(make(i)); b.put(make(i)); let a = make(i); let n = eat(a); i = i + (1 as i32); } return 0 as i32;').status, 0));
});
