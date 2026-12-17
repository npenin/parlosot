import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** runs `body` as the plain JavaScript module `lib.js`, which exports `run()` */
function runJavaScript(body: string): string
{
    return runProgram(`
import { run } from './lib.js';
export function main(): i32 { run(); return 0 as i32; }
`, { 'lib.js': body }).trim();
}

describe('parameters of class methods', () =>
{
    it('destructures array and object patterns, with defaults and rest, in .js', () =>
    {
        const out = runJavaScript(`
export function run() {
    var base = 10;
    class C {
        sum = 0;
        d = 0;
        constructor([a, b = 2] = [1], {c, ...rest} = {c: 3, d: 4}) { this.sum = a + b + c; this.d = rest.d; }
        m([x, ...others], {y: {z} = {z: 5}} = {}) { return x + others.length + z + base; }
        static s([a] = [7], ...more) { return a + more.length; }
        set v([p, q]) { this.sum = p + q; }
        get v() { return this.sum; }
        async n({a}) { console.log(a); }
        obj({a, b} = {a: 'x', b: 'y'}) { return a + b; }
        dflt(p = 1) { return p + 1; }
        none(p) { return p; }
    }
    var o = new C();
    console.log(o.sum);
    console.log(o.d);
    console.log(o.m([1, 2, 3]));
    console.log(C.s());
    console.log(C.s([1], 2, 3));
    o.v = [20, 22];
    console.log(o.v);
    o.n({a: 'async'});
    console.log(o.obj());
    console.log(o.dflt());
    console.log(o.dflt(5));
    console.log(o.none(4));
}
`);
        assert.strictEqual(out, ['6', '4', '18', '7', '3', '42', 'async', 'xy', '2', '6', '4'].join('\n'));
    });

    it('types the parameters of a top-level .js class', () =>
    {
        const out = runJavaScript(`
class C { m([a, b]) { console.log(a + b); } static s({x}) { console.log(x); } later(a) { this.sooner(a); } sooner(a) { console.log(a[0]); } }
export function run() { new C().m([1, 2]); C.s({x: 4}); new C().later([5]); }
`);
        assert.strictEqual(out, ['3', '4', '5'].join('\n'));
    });

    it('lets a .js parameter with a default take any value', () =>
    {
        const out = runJavaScript(`
class C {
    constructor(x = 1) { console.log(x); }
    m(x = 'a') { console.log(x); }
    n([y] = []) { console.log(y); }
}
export function run() { const c = new C(); new C('s'); c.m(); c.m(5); c.n(); c.n([7]); }
`);
        assert.strictEqual(out, ['1', 's', 'a', '5', 'undefined', '7'].join('\n'));
    });

    it('destructures them in .tsn: constructors, static methods, defaults and capturing classes', () =>
    {
        const out = runProgram(`
import { printf } from 'std:libc';
interface P { x: i32; y: i32 }
class C
{
    total: i32 = 0 as i32;
    constructor([a, b]: i32[]) { this.total = a + b; }
    add({ x, y }: P, [z]: i32[] = [3 as i32]): i32 { return x + y + z + this.total; }
    static first([a]: i32[]): i32 { return a; }
}
export function main(): i32
{
    const k = 100 as i32;
    class D { m([a]: i32[]): i32 { return a + k; } }
    const c = new C([1 as i32, 2 as i32]);
    printf("%d %d %d\\n", c.add({ x: 1 as i32, y: 2 as i32 }), C.first([5 as i32]), new D().m([1 as i32]));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), '9 5 101');
    });
});
