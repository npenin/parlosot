import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// a class declared in a function that uses the function's variables: each evaluation of the declaration makes a new class
describe('a class that captures variables of its function', () =>
{
    it('reads and writes them from methods, the constructor and field initializers', () =>
    {
        const out = runProgram(`
function make(base: number): number
{
    let calls = 0;
    class Adder
    {
        total: number = base;
        constructor(extra: number) { calls++; this.total += extra; }
        add(n: number): number { calls++; return this.total + base + n; }
    }
    const sum = new Adder(5).add(1);
    return sum * 100 + calls;
}

export function main(): i32
{
    console.log(make(10), make(20));
    return 0 as i32;
}
`);
        assert.equal(out, '2602 4602\n');
    });

    it('keeps two classes of two calls alive at once', () =>
    {
        const out = runProgram(`
function make(tag: string): any[]
{
    class Named
    {
        static label(): string { return tag + "!"; }
        name(): string { return tag; }
    }
    return [Named, new Named(), Named.label()];
}

export function main(): i32
{
    const a = make("a");
    const b = make("b");
    console.log(a[1].name(), b[1].name(), a[2], b[2]);
    const First: any = a[0];
    const Second: any = b[0];
    console.log(First === Second, a[1] instanceof First, a[1] instanceof Second, a[1].constructor === First);
    console.log(new First().name(), First.name);
    return 0 as i32;
}
`);
        assert.equal(out, 'a b a! b!\nfalse true false true\na Named\n');
    });

    it('has a class of its own in each re-entry of a recursive function', () =>
    {
        const out = runProgram(`
function walk(depth: number): string
{
    class Level { get(): number { return depth; } }
    const mine = new Level();
    const inner = depth > 0 ? walk(depth - 1) : "";
    return String(mine.get()) + String(new Level().get()) + " " + inner;
}

export function main(): i32
{
    console.log(walk(2));
    return 0 as i32;
}
`);
        assert.equal(out, '22 11 00 \n');
    });

    it('may name itself, construct itself and be called through a detached method', () =>
    {
        const out = runProgram(`
function run(step: number): number
{
    let seen: any;
    let count = 0;
    class C
    {
        self(): void { seen = C; count += step; }
        again(): C { return new C(); }
    }
    const c = new C().again();
    c.self();
    const method: any = (C as any).prototype.self;
    method();
    return seen === C ? count : -1;
}

export function main(): i32
{
    console.log(run(3));
    return 0 as i32;
}
`);
        assert.equal(out, '6\n');
    });

    it('supports accessors, static members and a base class that captures too', () =>
    {
        const out = runProgram(`
function make(start: number): string
{
    class Base
    {
        static made: number = start;
        v: number;
        constructor(v: number) { this.v = v + start; }
        get twice(): number { return this.v * 2; }
        set twice(n: number) { this.v = n / 2 + start; }
        hello(): string { return "base" + String(start); }
    }
    class Derived extends Base
    {
        constructor() { super(1); }
        hello(): string { return "derived " + super.hello(); }
    }
    const d = new Derived();
    const before = d.twice;
    d.twice = 8;
    return String(before) + " " + String(d.v) + " " + d.hello() + " " + String(Derived.made) + " " + String(d instanceof Base);
}

export function main(): i32
{
    console.log(make(10));
    return 0 as i32;
}
`);
        assert.equal(out, '22 14 derived base10 10 true\n');
    });

    it('forwards to a capturing base through subclasses, with native integers, defaults, `name` and `length`', () =>
    {
        const out = runProgram(`
class Root { r(): string { return "root"; } }
function make(k: i32, s: string): void
{
    class A extends Root
    {
        n: i32;
        constructor(n: i32) { super(); this.n = (n + k) as i32; }
        show(): string { return s + String(this.n) + this.r(); }
    }
    class B extends A { }
    class D extends B { constructor(x: number = 7) { super(x as i32); } }
    console.log(new A(1 as i32).show(), new B(2 as i32).show(), new D().show(), new D(3).show());
    console.log(A.name, B.name, A.length, new B(1 as i32) instanceof Root);
}
export function main(): i32
{
    make(100 as i32, "x");
    return 0 as i32;
}
`);
        assert.equal(out, 'x101root x102root x107root x103root\nA B 1 true\n');
    });

    it('defines a static and an instance accessor of one name, in a `.js` file', () =>
    {
        const out = runProgram(`
import { run } from './m.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'm.js': `
export function run()
{
    var x = 0;
    class C { set eval(v) { x = v; } static set eval(v) { x = v * 10; } }
    new C().eval = 1;
    console.log(x);
    C.eval = 3;
    console.log(x);
}
`,
        });
        assert.equal(out, '1\n30\n');
    });
});
