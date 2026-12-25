import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const run = (declarations: string, printed: string, files: Record<string, string> = {}) =>
    runProgram(`${declarations}\nexport function main(): i32 { console.log(${printed}); return 0 as i32; }\n`, files);

describe('`super` in a static member', () =>
{
    it('calls the static method of the parent, or the one it inherits, never an instance method', () => assert.equal(run(`
class G { static far(): number { return 1; } static hidden(n: number): string { return "static" + n; } }
class A extends G {
    static m(): number { return 10; }
    m(): number { return -1; }
    hidden(): number { return -2; }
}
class B extends A {
    static m(): number { return super.m() + 1; }
    static far(): number { return super.far() + 100; }
    static hidden(n: number): string { return super.hidden(n) + "!"; }
    static arrow(): number { const twice = () => super.m() * 2; return twice(); }
    static value(): number { const f = super.m; return f(); }
    m(): number { return super.m() - 1; }
}
`, 'B.m(), B.far(), B.hidden(4), B.arrow(), B.value(), new B().m()'), '11 101 static4! 20 10 -2\n'));

    it('takes arguments like a call of the parent by its name', () => assert.equal(run(`
class A {
    static join(a: string, b: number = 5): string { return a + b; }
    static opt(a?: string): string { return a ?? "none"; }
    static many(...xs: number[]): number { return xs.length; }
    static map(f: (x: number) => number): number { return f(4); }
    static pick<U>(x: U): U { return x; }
}
class B extends A {
    static join(a: string, b: number = 6): string { return super.join(a) + super.join(a, b); }
    static opt(a?: string): string { return super.opt() + super.opt(a); }
    static many(...xs: number[]): number { return super.many(...xs) + super.many(1, 2, 3); }
    static map3(): number { return super.map(x => x * 3); }
    static text(): string { return super.pick("p").toUpperCase(); }
}
`, 'B.join("x"), B.opt("z"), B.many(1), B.map3(), B.text()'), 'x5x6 nonez 4 12 P\n'));

    it('reads the static fields and getters of the parent', () => assert.equal(run(`
class G { static far: number = 40; static get text(): string { return "got"; } }
class A extends G { static n: number = 7; }
class B extends A {
    static n: number = 8;
    static after: number = super.n + 1;
    static sum(): number { return super.n + super.far; }
    static get text(): string { return super.text + "!"; }
}
`, 'B.sum(), B.text, B.after'), '47 got! 8\n'));

    // `this` is the class that declares the member (see static-this.test.ts)
    it('leaves `this` of the parent\'s method the class that declares it', () => assert.equal(run(`
class A { static n: number = 7; static self(): number { return this.n; } }
class B extends A { static n: number = 8; static self(): number { return super.self(); } }
`, 'B.self()'), '7\n'));

    it('works with a parent of another module, a generic one, a native one and one that uses variables of its function', () => assert.equal(run(`
import { Far } from './far.js';
class FromFar extends Far { static m(a: number): number { return super.m(a) + super.n; } }
class Box<T> { v: T; constructor(v: T) { this.v = v; } static make(n: number): Box<number> { return new Box<number>(n); } }
class Named extends Box<string> { static six(): number { return super.make(6).v; } }
native class Low { static f: i32 = 4 as i32; static m(a: i32): i32 { return a + (1 as i32); } }
native class High extends Low { static m(a: i32): i32 { return super.m(a) + super.f; } }
function local(k: number): number
{
    class A { static f: number = k * 2; static m(): number { return k; } }
    class B extends A { static m(): number { return super.m() + super.f; } }
    return B.m();
}
`, 'FromFar.m(10), Named.six(), High.m(3 as i32), local(5)',
    { 'far.tsn': 'export class Far { static n: number = 3; static m(a: number, b: number = 2): number { return a * b; } }' }), '23 6 8 15\n'));

    it('works when the class is used as a value', () => assert.equal(runProgram(`
class A { static m(): number { return 10; } }
class B extends A { static m(): number { return super.m() + 1; } }
export function main(): i32
{
    const held = B;
    const any: any = B;
    console.log(held.m(), any.m());
    return 0 as i32;
}
`), '11 11\n'));
});
