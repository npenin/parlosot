/**
 * `Lend<T>`: how code that is not `owned` holds owned values (OwnershipExtension, stage 5b).
 * Run with: pnpm build && node --enable-source-maps --test dist/test/ownership-lend.test.js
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
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-lend-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const prelude = `import { puts } from 'std:libc';
owned native class Vec { x: i32; public drop(): void { puts("drop"); } }
owned native class Plain { x: i32; }
native class Loose { x: i32; }
owned function make(): Vec { let v = new Vec(); v.x = 7 as i32; return v; }
owned function sum(v: borrow readonly Vec): i32 { return v.x; }
owned function bump(v: borrow Vec): i32 { v.x = v.x + (1 as i32); return v.x; }
owned function eat(v: Vec): i32 { return v.x; }
owned function same(v: borrow readonly Vec): borrow(v) readonly Vec { return v; }
owned function plain(): Plain { return new Plain(); }
function other(): i32 { return 1 as i32; }
function loose(): Loose { return new Loose(); }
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

const run = (source: string) =>
{
    const result = build(source, '--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
    assert.ok(result.ok, result.output);
    return spawnSync(result.out, { encoding: 'utf8' });
};

function rejects(source: string, message: RegExp): void
{
    const result = build(source);
    assert.ok(!result.ok, 'expected a compile error');
    assert.match(result.output, message);
}

describe('Lend, refused', () =>
{
    for (const [what, body, message] of [
        ['reading the value of a handle', 'let h = Lend.run(make); return h.value.x;', /'value' is private to Lend/],
        ['reading it through a declared type', 'let h: Lend<Vec> = Lend.run(make); let v = h.value; return 0 as i32;', /'value' is private to Lend/],
        ['building a handle by hand', 'let h = new Lend<i32>(1 as i32); return 0 as i32;', /made by Lend\.run or Lend\.of/],
        ['taking an owned value out', 'let h = Lend.run(make); let v = h.take(); return 0 as i32;', /only owned code can/],
        ['taking it out of the result of a chain', 'let v = Lend.run(make).take(); return 0 as i32;', /only owned code can/],
        ['a function that is not owned', 'let h = Lend.run(other); return 0 as i32;', /takes an owned function/],
        ['a lambda', 'let h = Lend.run(() => 1 as i32); return 0 as i32;', /takes an owned function/],
        ['a callback that takes the value', 'let h = Lend.run(make); let n = h.with(eat); return 0 as i32;', /must be 'borrow readonly Vec'/],
        ['an exclusive borrow given to with()', 'let h = Lend.run(make); let n = h.with(bump); return 0 as i32;', /must be 'borrow readonly Vec'/],
        ['a callback that returns a borrow', 'let h = Lend.run(make); let n = h.with(same); return 0 as i32;', /returns a borrow/],
        ['a class that is not owned', 'let h = Lend.of(loose()); return 0 as i32;', /'Loose' is neither/],
    ] as const)
        it(what, () => rejects(`${prelude}function f(): i32 { ${body} }\n${main}`, message));

    for (const [what, body, message] of [
        ['using a value after handing it to a Lend', 'let v = make(); let h = Lend.of(move v); return v.x;', /moved value 'v'/],
        ['dropping what take() gives on the floor', 'let h = Lend.run(make); h.take(); return 0 as i32;', /exactly one owner/],
    ] as const)
        it(`in owned code: ${what}`, () => rejects(`${prelude}owned function f(): i32 { ${body} }\n${main}`, message));
});

describe('a class of the program called Lend', () =>
{
    it('is an ordinary class', () =>
    {
        const result = build(`native class Lend<T> { value: T; constructor(v: T) { this.value = v; } }
function main(): i32 { let h = new Lend<i32>(3 as i32); return h.value; }
`);
        assert.ok(result.ok, result.output);
    });
});

describe('Lend, native run', { skip: !hasToolchain }, () =>
{
    it('runs callbacks on the value and destroys it once, on release()', () =>
    {
        const result = run(`${prelude}function main(): i32
{
    let h: Lend<Vec> = Lend.run(make);
    let total = h.with(sum).take() + h.withMut(bump).take();
    puts("before");
    h.release();
    puts("after");
    let p = Lend.run(plain);
    p.release();
    return total;
}
`);
        assert.equal(result.status, 15, result.stderr);
        assert.equal(result.stdout, 'before\ndrop\nafter\n');
    });

    it('hands values between owned code and handles', () =>
    {
        const result = run(`${prelude}owned function wrap(): Lend<Vec> { let v = make(); return Lend.of(move v); }
owned function unwrap(h: Lend<Vec>): i32 { let v = h.take(); return v.x; }
owned function main(): i32
{
    let h = wrap();
    let total = unwrap(h);
    let n = Lend.of(2 as i32);
    puts("end");
    return total + n.take();
}
`);
        assert.equal(result.status, 9, result.stderr);
        assert.equal(result.stdout, 'drop\nend\n');
    });

    for (const [what, body] of [
        ['a second release()', 'h.release(); h.release();'],
        ['with() on a released handle', 'h.release(); let n = h.with(sum);'],
        ['release() through a copy of the handle', 'let g = h; g.release(); h.release();'],
    ] as const)
        it(`aborts on ${what}`, () =>
        {
            const result = run(`${prelude}function main(): i32 { let h = Lend.run(make); ${body} return 0 as i32; }\n`);
            assert.equal(result.signal, 'SIGABRT');
            assert.equal(result.stdout.split('drop').length - 1, 1, result.stdout);
        });
});
