import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// test262 phase A (TEST262_PLAN.md): plain JavaScript that the compiler rejected or got wrong
describe('plain JavaScript syntax', () =>
{
    it('a `var` belongs to its whole function, holds undefined until assigned, and may be declared twice', () =>
    {
        const out = runProgram(`
function f(): any
{
    const before = String(a);
    var a = 1;
    if (a === 1) { var b = 2; }
    for (var i = 0; i < 3; i++) { a = a + i; }
    for (var k of [10, 20]) { a = a + k; }
    var a = a + 100;
    return before + " " + String(a + b) + " " + String(i) + " " + String(k);
}

export function main(): i32
{
    console.log(f());
    return 0 as i32;
}
`);
        assert.equal(out, 'undefined 136 3 20\n');
    });

    it('`+` on values only known at run time adds numbers and joins text', () =>
    {
        const out = runProgram(`
function add(a: any, b: any): any { return a + b; }

export function main(): i32
{
    console.log(add(1, 2), add("x", 2), add(2, "x"), add(undefined, 1), add(null, 1), add(true, 1));
    let n: any = 3;
    console.log(n + 4, 4 + n);
    return 0 as i32;
}
`);
        assert.equal(out, '3 x2 2x NaN 1 2\n7 7\n');
    });

    it('`function () {}` is an expression, and an object literal may have number keys', () =>
    {
        const out = runProgram(`
function call(f: any): any { return f(); }

export function main(): i32
{
    var g = function() { return 5; };
    var o = { 0: 11, 1.5: 12, length: 2 };
    console.log(g(), call(function() { return 7; }), o["0"], o["1.5"], o.length);
    return 0 as i32;
}
`);
        assert.equal(out, '5 7 11 12 2\n');
    });

    it('a class expression is a class (an anonymous one is named after its variable)', () =>
    {
        const out = runProgram(`
class Base { hello(): string { return "base"; } }
var C = class extends Base { hi(): string { return "C:" + this.hello(); } };
const D = class Named { v(): number { return 3; } };

export function main(): i32
{
    console.log(new C().hi(), new D().v());
    return 0 as i32;
}
`);
        assert.equal(out, 'C:base 3\n');
    });

    it('a class declared in a function, and one in a method of it, are classes like any other', () =>
    {
        const out = runProgram(`
function make(): number
{
    class Point
    {
        x: number;
        constructor(x: number) { this.x = x; }
        twice(): number
        {
            class Helper { double(n: number): number { return n * 2; } }
            return new Helper().double(this.x);
        }
    }
    class Point3 extends Point { more(): number { return this.twice() + 1; } }
    return new Point3(4).more();
}

function other(): string
{
    class Point { name(): string { return "other"; } }
    return new Point().name();
}

export function main(): i32
{
    console.log(make(), other());
    return 0 as i32;
}
`);
        assert.equal(out, '9 other\n');
    });

    it('a class declared in a function may use the variables of the function', { todo: 'a local class that captures is not lifted yet' }, () =>
    {
        const out = runProgram(`
function make(base: number): number
{
    class Adder { add(n: number): number { return base + n; } }
    return new Adder().add(1);
}

export function main(): i32
{
    console.log(make(10), make(20));
    return 0 as i32;
}
`);
        assert.equal(out, '11 21\n');
    });

    it('parses static blocks, static getters, string, number and computed member names', () =>
    {
        const out = runProgram(`
class A
{
    static x = 3;
    static m() { return 4; }
    static { A.x = A.x + A.m(); }
    ;
    'quoted'() { return 1; }
    [1 + 1]() { return 2; }
    ['k' + 1] = 6;
    static get s() { return 8; }
}

export function main(): i32
{
    const a = new A();
    console.log(A.x, A.s, a.quoted(), a['2'](), a.k1);
    return 0 as i32;
}
`);
        assert.equal(out, '7 8 1 2 6\n');
    });

    it('parses object literal computed keys and computed method names', () =>
    {
        const out = runProgram(`
const o = {
    a: 1,
    [1 + 1]: 2,
    'q'() { return 3; },
    ['m' + 'n']() { return 4; },
};

export function main(): i32
{
    o.a = 2;
    console.log(o.a, o['2'], o.q(), o.mn());
    return 0 as i32;
}
`);
        assert.equal(out, '2 2 3 4\n');
    });

    it('a function declared in a function is hoisted: it may be called before its declaration, call a later one, recurse and capture', () =>
    {
        const out = runProgram(`
function outer(k: number): number
{
    var base = 100;
    const early = twice(3);
    function twice(n: number): number { return add(n, n) + k + base; }
    function add(a: number, b: number): number { return a + b; }
    function fact(n: number): number { return n > 1 ? n * fact(n - 1) : 1; }
    return early + fact(4);
}

export function main(): i32
{
    console.log(outer(1));
    return 0 as i32;
}
`);
        assert.equal(out, '131\n');
    });

    it('in a .js module, a value the inference cannot type is any', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    function above(val, idx, obj) { return val > 10; }
    var total;
    total = [12, 11, 9].filter(above).length;
    console.log(String(total) + " " + String([12, 13].every(above)));
}
`});
        assert.equal(out, '2 true\n');
    });

    it('a function without a return annotation gives its value to the module that imports it', { todo: 'the importer sees the hoisted `void` signature: nothing is printed' }, () =>
    {
        const out = runProgram(`
import { above } from './lib.tsn';

export function main(): i32
{
    console.log(above(12));
    return 0 as i32;
}
`, { 'lib.tsn': `export function above(v: number) { return v > 10; }\n` });
        assert.equal(out, 'true\n');
    });

    it('isNaN and isFinite take any value and convert it with ToNumber, as arithmetic on any does', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    var o = {};
    var s = "3";
    console.log(isNaN(NaN), isNaN(1), isNaN("x"), isNaN(" 12 "), isNaN(undefined), isNaN(null), isNaN(true), isNaN(o));
    console.log(isFinite(1), isFinite(Infinity), isFinite("1e3"), isFinite(null), isFinite(NaN), s * 2);
}
`});
        assert.equal(out, 'true false true false true false false true\ntrue false true true false 6\n');
    });

    it('symbols: unique values, descriptions, typeof, property keys, the registry and well-known symbols', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    const typed = Symbol("typed");
    console.log(typeof typed, typed.toString(), typed.description);
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    var a = Symbol("a");
    var b = Symbol("a");
    console.log(typeof a, a === b, String(a), String(Symbol()), a.description);
    var o = {};
    o[a] = 1;
    o[b] = 2;
    o["x"] = 3;
    console.log(o[a], o[b], o["x"]);
    var it = { [Symbol.iterator]() { return 5; } };
    console.log(typeof it[Symbol.iterator], Symbol.for("k") === Symbol.for("k"), Symbol.keyFor(Symbol.for("k")), String(Symbol.iterator));
}
`});
        assert.equal(out, 'symbol false Symbol(a) Symbol() a\n1 2 3\nfunction true k Symbol(Symbol.iterator)\nsymbol Symbol(typed) typed\n');
    });

    it('parses parameter patterns with defaults, the comma operator, line continuations and a declaration before `[`', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    function a([x = 5, y]) { return x + y; }
    function b({ p, q = 2 }) { return p + q; }
    function c([[m, n] = [4, 5]] = []) { return m + n; }
    function d({ k: z = 9 } = {}) { return z; }
    console.log(a([undefined, 2]), b({ p: 1 }), c(), d());
    var i = 0, j = 5, count = 0;
    for (; i < 3; i++, j--) count++;
    count++, count++;
    var last = (count++, count + 10);
    var text = 'a\\
b';
    console.log(count, i, j, last, text);
    function e() { return 1; }
    [6, 7].forEach(function (v) { console.log(v); });
}
`});
        assert.equal(out, '7 3 9 9\n6 3 2 16 ab\n6\n7\n');
    });

    it('parses unary plus, $ and escaped identifiers, every numeric literal form, for heads with existing targets, destructuring assignment', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': [
                'export function run() {',
                '  var s = "3", n = 2, $ = 1, a$b = 2;',
                '  var obj = { \\u0065lse() { return 42; } };',
                '  console.log(+s, +n, +Infinity, 1 + +n, $ + a$b, obj.else(), obj.\\u0065lse());',
                '  console.log(0..toString(), .5, 5., 0x1F, 0X1f, 0b101, 0B11, 0o17, 010, 08, 1e3, 1_000);',
                '  var k, x, a, b, o = {}, t = 0, text = "";',
                '  for (k in { p: 1, q: 2 }) { text = text + k; }',
                '  for (x of [1, 2, 3]) { t = t + x; }',
                '  for ([a, b] of [[1, 2], [3, 4]]) { t = t + a * b; }',
                '  for (o.v of [5, 6]) { }',
                '  console.log(text, t, o.v);',
                '  var p, q, r;',
                '  [p, q] = [1, 2]; [p, q] = [q, p];',
                '  ({ p, q: q } = { p: p + 10, q: q + 20 });',
                '  [o.a, ...r] = [7, 8, 9];',
                '  console.log(p, q, o.a, r.length);',
                '}',
            ].join('\n')});
        assert.equal(out, '3 2 Infinity 3 3 42 42\n0 0.5 5 31 31 5 3 15 8 8 1000 1000\npq 20 6\n12 21 7 2\n');
    });

    it('BigInt: literals of any size, the operators, typeof, equality, and mixing with values known only at run time', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    const a = 10n, b = 3n;
    console.log(String(a + b), String(a - b), String(a * b), String(a / b), String(a % b), String(a ** b), String(-a), String(~a), !0n);
    console.log(a < b, a > b, a === 10n, a !== b, String(a << 100n), String(-a >> 1n), String(a & b), String(a | b), String(a ^ b));
    var x = 7n;
    x += 1n;
    console.log(String(x - 2n), String(x * x), String(x + 1n), x === 8n, typeof x, a == 10, String(0x1Fn));
    function add(p, q) { return p + q; }
    console.log(String(add(1n, 2n)), add(1n, "a"), String(BigInt("123456789012345678901234567890") + 1n), String(BigInt(42)));
}
`});
        assert.equal(out, '13 7 30 3 1 1000 -10 -11 true\nfalse true true true 12676506002282294014967032053760 -5 2 11 9\n6 64 9 true bigint true 31\n3 1a 123456789012345678901234567891 42\n');
    });

    it('object literals: `[k]` is the value of `k`, and a property after an accessor of its name replaces it', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    const key = "k";
    const f = { [key]: 1, [key + "m"]() { return 2; } };
    console.log(Object.keys(f).join(" "), f.k, f.km());
    const c = { get [key]() { return this.n; }, set [key](v) { this.n = v; }, n: 3 };
    console.log(c.k);
    c.k = 4;
    console.log(c.n);
    const d = { get a() { return 1; }, a: 2 };
    const e = { a: 2, get a() { return 1; } };
    console.log(d.a, e.a);
}
`});
        assert.equal(out, 'k km 1 2\n3\n4\n2 1\n');
    });

    it('a function declared in a function, or a named function expression, sees its own name', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';

export function main(): i32
{
    run();
    return 0 as i32;
}
`, {
            'lib.js': `
export function run() {
    function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }
    var fib = function fibonacci(n) { return n < 2 ? n : fibonacci(n - 1) + fibonacci(n - 2); };
    var self = function me() { return me; };
    function tag() { tag.seen = 1; return tag.seen; }
    console.log(fact(5), fib(10), self() === self, tag());
}
`});
        assert.equal(out, '120 55 true 1\n');
    });
});
