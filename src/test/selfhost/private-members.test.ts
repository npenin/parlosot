import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** the output of compiling `source` (which must fail) */
function compileFails(source: string): string
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-run-'));
    try
    {
        const file = path.join(dir, 'main.tsn');
        fs.writeFileSync(file, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '-c', path.join(repoRoot, 'compiler.config.json'), '-o', path.join(dir, 'out.ll')], { cwd: dir, encoding: 'utf8' });
        assert.notStrictEqual(build.status, 0, 'compiling should fail');
        return build.stdout + build.stderr;
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const counter = `
import { puts } from 'std:libc';
class Counter
{
    private count: number = 0;
    private static made: number = 0;
    constructor(private step: number) { Counter.made = Counter.made + 1; }
    private bump(): void { this.count = this.count + this.step; }
    tick(): number { this.bump(); return this.count; }
    same(other: Counter): boolean { return other.count === this.count; }
    static howMany(): number { return Counter.made; }
}
class Fast extends Counter
{
    constructor() { super(2); }
}
`;

describe('private members are reached only from inside their class', () =>
{
    it('the class itself reads and writes them, on this and on another instance', () =>
    {
        const out = runProgram(counter + `
export function main(): i32
{
    const a = new Counter(1);
    const b = new Counter(1);
    a.tick();
    b.tick();
    if (a.same(b) && Counter.howMany() === 2) puts('inside');
    if (new Fast().tick() === 2) puts('inherited method');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'inside\ninherited method');
    });

    for (const [what, access] of [
        ['a field', 'c.count'],
        ['a method', 'c.bump()'],
        ['a constructor parameter property', 'c.step'],
        ['a static field', 'Counter.made'],
        ['a field written to', 'c.count = 3'],
    ] as const)
        it(`${what} used outside is a compile error`, () =>
        {
            const output = compileFails(counter + `
export function main(): i32
{
    const c = new Counter(1);
    ${access};
    return 0 as i32;
}
`);
            assert.match(output, /'[a-z]+' is private to Counter/);
        });

    it('a subclass does not reach the private members of its base', () =>
    {
        const output = compileFails(counter + `
class Peek extends Counter
{
    constructor() { super(1); }
    look(): number { return this.count; }
}
export function main(): i32 { return 0 as i32; }
`);
        assert.match(output, /'count' is private to Counter/);
    });

    it('a static generic method uses them (each copy made for a type argument is still in the class)', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
native class Bag
{
    private static count: number = 0;
    static apply<T>(f: (n: number) => T): T { Bag.count = Bag.count + 1; return f(Bag.count); }
}
export function main(): i32
{
    Bag.apply<number>(n => n);
    if (Bag.apply<number>(n => n * 10) === 20) puts('static generic');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'static generic');
    });

    it("the data of a TypedArray is private", () =>
    {
        const output = compileFails(`
export function main(): i32
{
    const a = new TypedArray<u8>(3 as u32);
    const p = a.data;
    return 0 as i32;
}
`);
        assert.match(output, /'data' is private to TypedArray/);
    });
});
