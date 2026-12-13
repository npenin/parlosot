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

const shapes = `
import { puts } from 'std:libc';
class Shape
{
    protected sides: number = 0;
    protected static made: number = 0;
    constructor(protected scale: number) { Shape.made = Shape.made + 1; }
    protected grow(): void { this.scale = this.scale + 1; }
    protected size(): number { return this.scale; }
    same(other: Shape): boolean { return other.sides === this.sides; }
}
class Square extends Shape
{
    constructor() { super(1); this.sides = 4; }
    bigger(): number { this.grow(); return this.scale * this.sides; }
    twin(other: Square): boolean { return other.sides === this.sides; }
    static count(): number { return Shape.made; }
    protected size(): number { return super.size() * 10; }
    measured(): number { return this.size(); }
}
class Tiny extends Square
{
    constructor() { super(); }
    corners(): number { return this.sides; }
}
`;

describe('protected members are reached only from their class and its subclasses', () =>
{
    it('the class, its subclasses and theirs use them', () =>
    {
        const out = runProgram(shapes + `
export function main(): i32
{
    const a = new Square();
    const b = new Square();
    if (a.bigger() === 8) puts('subclass');
    if (a.twin(b) && a.same(b)) puts('other instance');
    if (Square.count() === 2) puts('static');
    if (new Tiny().corners() === 4) puts('grandchild');
    if (new Square().measured() === 10) puts('super');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'subclass\nother instance\nstatic\ngrandchild\nsuper');
    });

    for (const [what, access] of [
        ['a field', 's.sides'],
        ['a method', 's.grow()'],
        ['a constructor parameter property', 's.scale'],
        ['a static field', 'Shape.made'],
        ['a field written to', 's.sides = 3'],
        ['an inherited field on a subclass instance', 'new Square().sides'],
    ] as const)
        it(`${what} used outside is a compile error`, () =>
        {
            const output = compileFails(shapes + `
export function main(): i32
{
    const s = new Shape(1);
    ${access};
    return 0 as i32;
}
`);
            assert.match(output, /'[a-z]+' is protected in Shape/);
        });

    it('an unrelated class does not reach them', () =>
    {
        const output = compileFails(shapes + `
class Viewer
{
    look(s: Shape): number { return s.sides; }
}
export function main(): i32 { return 0 as i32; }
`);
        assert.match(output, /'sides' is protected in Shape/);
    });

    it('a static generic method of a subclass uses them (each copy made for a type argument is still in the class)', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
native class Base
{
    protected static made: number = 2;
}
native class Derived extends Base
{
    static apply<T>(f: (n: number) => T): T { return f(Base.made); }
}
export function main(): i32
{
    if (Derived.apply<number>(n => n * 10) === 20) puts('static generic');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'static generic');
    });

    it('a subclass reaches them only through its own instances, not through a base one', () =>
    {
        const output = compileFails(shapes + `
class Peek extends Shape
{
    constructor() { super(1); }
    look(s: Shape): number { return s.sides; }
}
export function main(): i32 { return 0 as i32; }
`);
        assert.match(output, /'sides' is protected in Shape/);
    });
});
