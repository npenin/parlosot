import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// A read or write of a property by a fixed name checks the site's cache in the compiled code itself (plain-class.ts, `emitCachedRead` /
// `emitCachedWrite`) and calls the runtime only when the check fails. Every expected output is what Node prints for the same program.
describe('inline property cache', () =>
{
    it('reads and writes through one site seeing several shapes, in the object and past its inline slots', () =>
    {
        const output = runProgram(`
// (each read typed: \`o.a + o.b\` on \`any\` returned as a \`number\` gives NaN today, a separate bug)
function readAll(o: any): number
{
    const a: number = o.a, b: number = o.b, c: number = o.c, d: number = o.d, e: number = o.e, f: number = o.f;
    return a + b + c + d + e + f;
}
function bump(o: any): void { o.f = o.f + 1; o.a = o.a + 1; }

export function main(): i32
{
    const big: any = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 };
    const other: any = { f: 60, e: 50, d: 40, c: 30, b: 20, a: 10 };
    let total = 0;
    for (let i = 0; i < 3; i++)
        total = total + readAll(big) + readAll(other);
    for (let i = 0; i < 3; i++)
    {
        bump(big);
        bump(other);
    }
    console.log(total, big.a, big.f, other.a, other.f);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '693 4 9 13 63\n');
    });

    it('an inherited property read inline sees the prototype change, and an own property shadowing it', () =>
    {
        const output = runProgram(`
class Shape
{
    area(): number { return 0; }
}
class Square extends Shape
{
    side: number;
    constructor(side: number) { super(); this.side = side; }
    area(): number { return this.side * this.side; }
}
function kind(o: any): any { return o.kind; }

export function main(): i32
{
    const q = new Square(2);
    const r: any = new Square(4);
    const proto: any = Object.getPrototypeOf(q);
    proto.kind = "square";
    r.kind = "mine";
    console.log(kind(q), kind(r), kind(q), kind(r), q.area(), r.area());
    Object.defineProperty(proto, "kind", { get: () => "computed", configurable: true });
    console.log(kind(q), kind(r));
    return 0 as i32;
}
`);
        assert.strictEqual(output, 'square mine square mine 4 16\ncomputed mine\n');
    });

    it('a proxy read through a site that cached a plain object still goes to its trap', () =>
    {
        const output = runProgram(`
function x(o: any): any { return o.x; }

export function main(): i32
{
    const plain: any = { x: "plain" };
    const target: { [key: string]: unknown } = { x: "target" };
    const p: any = new Proxy(target, {
        get: (t: { [key: string]: unknown }, key: string): unknown => key === "x" ? "trapped" : t[key]
    });
    console.log(x(plain), x(plain), x(p), x(plain), x(p));
    return 0 as i32;
}
`);
        assert.strictEqual(output, 'plain plain trapped plain trapped\n');
    });
});
