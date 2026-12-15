import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// `this` outside a class: the object a function is called on, typed as TypeScript types it. Every expected output is what Node prints.
describe('this in object literals and function expressions', () =>
{
    it('this in an object-literal method is the literal: typed, written, read through an arrow and captured variables kept', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const k = 10;
    const o = {
        n: 3,
        f() { return this.n + 1; },
        g: function () { return this.n + k; },
        h() { const twice = () => this.n * 2; return twice(); },
        set(v: number) { this.n = v; },
    };
    console.log(o.f(), o.g(), o.h());
    o.set(7);
    console.log(o.f(), o.g(), o.h(), o.n);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '4 13 6\n8 17 14 7\n');
    });

    it('a getter or setter given to Object.defineProperty is called with the object as this (any)', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const p = { a: 1, b: 2 };
    Object.defineProperty(p, "x", {
        get: function () { return this.a + 100; },
        set: function (v: number) { this.b = v * 2; },
        configurable: true,
    });
    console.log(p.x);
    p.a = 5;
    console.log(p.x);
    (p as any).x = 21;
    console.log(p.b);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '101\n105\n42\n');
    });

    it('a this: parameter types this and is not an argument; a call without receiver sees undefined', () =>
    {
        const output = runProgram(`
function total(this: { n: number }, extra: number): number { return this.n + extra; }
function who(this: any): string { return this === undefined ? "nobody" : "somebody"; }
export function main(): i32
{
    const o = { n: 3, total, who };
    console.log(o.total(4), o.who(), who());
    return 0 as i32;
}
`);
        assert.strictEqual(output, '7 somebody nobody\n');
    });

    it('call and apply on a function known only at run time hand over the receiver, also for the descriptor of a class accessor', () =>
    {
        const output = runProgram(`
class Temp
{
    c: number = 10;
    get f(): number { return this.c * 2; }
    set f(v: number) { this.c = v / 2; }
}
export function main(): i32
{
    const t = new Temp();
    const d: any = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), "f");
    console.log(typeof d.get, typeof d.set);
    console.log(d.get.call(t));
    d.set.call(t, 100);
    console.log(t.c);
    d.set.apply(t, [60]);
    console.log(d.get.apply(t, []), t.c);
    const o: any = { n: 5, add: function (a: number, b: number) { return this.n + a + b; } };
    const add: any = o.add;
    console.log(add.call(o, 1, 2), add.apply({ n: 100 }, [1, 2]));
    return 0 as i32;
}
`);
        assert.strictEqual(output, 'function function\n20\n50\n60 30\n8 103\n');
    });
});
