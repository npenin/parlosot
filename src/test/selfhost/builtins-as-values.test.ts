/**
 * Built-ins and their members taken as values, and writes on things that are not plain objects: never a silent `undefined`, a link or
 * `llc` error, or a segfault. What has no value yet says so.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/builtins-as-values.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** `body` as a function of a plain JavaScript module, where what the inference cannot type is `any` */
const javascript = (body: string) => runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `export function run() {
function report(f) { try { console.log(f()); } catch (e) { console.log(e.message); } }
${body}
}
` }).trim().split('\n');

const compileError = (body: string, message: RegExp) => assert.throws(() => javascript(body), message);

describe('writes on values that are not plain objects', () =>
{
    it('writes and reads the properties of a function, however it is held', () =>
    {
        assert.deepStrictEqual(javascript(`
    var f = function () {};
    f.x = 1;
    console.log(f.x);
    function G() {}
    G.prototype.get = function () { return 3; };
    console.log(new G().get(), G.prototype.constructor === G);
    var H = function () {};
    H.prototype.get = function () { return 4; };
    console.log(new H().get());
    function set(o) { o.y = 2; return o.y; }
    console.log(set(f), f.y);`),
            ['1', '3 true', '4', '2 2']);
    });

    it('throws a TypeError for a primitive', () =>
    {
        assert.deepStrictEqual(javascript(`
    function write(value) { try { value.x = 1; console.log("written"); } catch (e) { console.log(e instanceof TypeError, e.message); } }
    write(1);
    write("abcd");
    write(true);
    write(undefined);
    var s = "text";
    report(function () { s.x = 1; return "written"; });`),
            [
                "true Cannot create property 'x' on number",
                "true Cannot create property 'x' on string",
                "true Cannot create property 'x' on boolean",
                "true Cannot set properties of undefined (setting 'x')",
                "Cannot create property 'x' on string",
            ]);
    });
});

describe('built-in members read as values', () =>
{
    it('says so instead of giving undefined', () =>
    {
        assert.deepStrictEqual(javascript(`
    var list = [1];
    report(function () { return typeof list.join; });
    function f() {}
    report(function () { return typeof f.call; });
    var map = new Map();
    report(function () { return typeof map.get; });
    var n = 1;
    report(function () { return typeof n.toFixed; });
    var o = {};
    function read(v) { return v.hasOwnProperty; }
    report(function () { return typeof read(o); });
    console.log(typeof list.nothing, list.length, o.nothing);`),
            [
                "Reading the method 'join' of an array as a value is not supported yet",
                "Reading the method 'call' of a function as a value is not supported yet",
                "Reading the method 'get' of an object of this kind as a value is not supported yet",
                "Reading the method 'toFixed' of a number as a value is not supported yet",
                "Reading the method 'hasOwnProperty' of an object as a value is not supported yet",
                'undefined 1 undefined',
            ]);
    });

    it('is a compile error where the type is known', () =>
    {
        compileError(`var push = [].push;`, /'push' cannot be read as a value/);
        compileError(`var charAt = 'ab'.charAt;`, /'charAt' cannot be read as a value/);
    });
});

describe('built-ins as values', () =>
{
    it('gives namespaces, globals and constructors a value with a name, one per program', () =>
    {
        assert.deepStrictEqual(javascript(`
    var m = Math;
    console.log(typeof m, typeof JSON, typeof Reflect, m === Math);
    var names = [Object, Function, Array, String, Number, Boolean, Symbol, BigInt, RegExp, Map, Set, WeakMap, WeakSet, parseInt, parseFloat, isNaN, isFinite];
    var line = "";
    for (var i = 0; i < names.length; i++)
        line = line + (typeof names[i]) + ":" + names[i].name + "/" + names[i].length + " ";
    console.log(line);
    var a = Array;
    console.log(a === Array, a !== Object, Number.parseInt === parseInt, Number.parseFloat === parseFloat);`), [
            'object object object true',
            'function:Object/1 function:Function/1 function:Array/1 function:String/1 function:Number/1 function:Boolean/1 function:Symbol/0 function:BigInt/1 function:RegExp/2 function:Map/0 function:Set/0 function:WeakMap/0 function:WeakSet/0 function:parseInt/2 function:parseFloat/1 function:isNaN/1 function:isFinite/1 ',
            'true true true true',
        ]);
    });

    it('calls the functions through the value, and through a method read without a call', () =>
    {
        assert.deepStrictEqual(javascript(`
    var m = Math;
    var floor = Math.floor;
    console.log(m.floor(1.5), floor(2.5), floor.name, floor.length, m.max(1, 5, 3), m.PI > 3, m.min());
    var p = parseInt, q = parseFloat, n = isNaN, f = isFinite;
    console.log(p("12px"), p("ff", 16), q("1.5e1"), n("x"), f("3"));
    var keys = Object.keys, is = Array.isArray, json = JSON;
    console.log(keys({ a: 1, b: 2 }).join(), is([1]), is(1), json.stringify({ a: [1] }), json.parse("[2]")[0]);
    var s = String, num = Number, b = Boolean;
    console.log(s(12) + s(), num("4") + num(), b(""), b(1), num.isInteger(4), s.fromCharCode(65, 66));
    var map = Math.abs;
    console.log([1, 2].map(function (x) { return map(-x); }).join());`), [
            '1 2 floor 1 5 true Infinity',
            '12 255 15 true true',
            'a,b true false {"a":[1]} 2',
            '12 4 false true true AB',
            '1,2',
        ]);
    });

    it('passes a built-in to a function and builds with it', () =>
    {
        assert.deepStrictEqual(javascript(`
    function make(C, a, b) { return new C(a, b); }
    var A3 = Array;
    console.log(make(Array, 1, 2).join(), new A3(3).length, make(Map).size, make(Set, [1, 1, 2]).size, make(RegExp, "a+", "g") instanceof RegExp);
    var A = Array, O = Object;
    console.log(A(2).length, typeof O(), new A().length);
    var M = Map;
    report(function () { M(); return "no"; });`), [
            '1,2 3 0 2 true',
            '2 object 0',
            "Constructor Map requires 'new'",
        ]);
    });

    it('works as a callback, written directly or held in a variable', () =>
    {
        assert.deepStrictEqual(javascript(`
    console.log([1, 0, 2].filter(Boolean).join(), ["1", "x"].filter(isNaN).join(), [1, -2].map(Math.abs).join());
    console.log(["1.5"].map(parseFloat).join(), ["7", "8"].map(parseInt).join());
    var b = Boolean, n = isNaN, p = parseInt, f = parseFloat;
    console.log([1, 0, 2].filter(b).join(), ["1", "x"].filter(n).join(), ["7", "8"].map(p).join(), [3, 4].map(f).join());
    console.log(b(), n(), p("ff", 16), f());
    var abs = Math.abs, pow = Math.pow;
    console.log([1, -2].map(abs).join(), pow(2, 3), abs());`), [
            '1,2 x 1,2',
            '1.5 7,NaN',
            '1,2 x 7,NaN 3,4',
            'false true 255 NaN',
            '1,2 8 NaN',
        ]);
    });

    it('tells instanceof and constructor', () =>
    {
        assert.deepStrictEqual(javascript(`
    function check(x, C) { return x instanceof C; }
    console.log(check([], Array), check([], Object), check(1, Number), check(new Map(), Map), check(new Set(), Map), check(function () {}, Function), check({}, Function), check(null, Object));
    console.log([1] instanceof Array, /a/ instanceof RegExp, "a" instanceof String, ({}) instanceof Object);
    function ctor(x) { return x.constructor; }
    console.log(ctor([]) === Array, ctor("a") === String, ctor(1) === Number, ctor(true) === Boolean, ctor({}) === Object, ctor(new Map()) === Map, ctor(function () {}) === Function, ctor(/a/) === RegExp);
    console.log([].constructor === Array, ctor([1]).name, new TypeError("x").constructor === TypeError);
    function G() {}
    console.log(new G().constructor === G, ({ constructor: 3 }).constructor);`), [
            'true true false true false true false false',
            'true true false true',
            'true true true true true true true true',
            'true Array true',
            'true 3',
        ]);
    });

    it('has call, apply and bind at run time', () =>
    {
        assert.deepStrictEqual(javascript(`
    function use(f) {
        console.log(f.call(null, 1, 2, 3, 4, 5), f.apply(null, [1, 2, 3]));
        var g = f.bind(null, 1, 2);
        console.log(g(3));
    }
    function add(a, b, c) { return [a, b, c].join("|"); }
    var both = { add: add, max: Math.max, note: "" };
    use(both.add);
    use(both.max);
    var max = Math.max;
    var bound = max.bind(null, 1);
    console.log(bound.name, bound.length, bound(0));
    function read(o) {
        var f = function () { return this.x; };
        var b = f.bind(o);
        console.log(f.call(o), f.apply(o), b());
    }
    read({ x: 7 });
    var texts = { p: parseInt, n: Number, note: "" };
    function call(f) { return f.call(undefined, "8"); }
    console.log(call(texts.p), call(texts.n));`), [
            '1|2|3 1|2|3',
            '1|2|3',
            '5 3',
            '3',
            'bound max 1 1',
            '7 7 7',
            '8 8',
        ]);
    });

    it('keeps what a module declares under the same name', () =>
    {
        assert.deepStrictEqual(javascript(`
    function parseInt(x) { return x + 1; }
    var g = parseInt;
    console.log(g(1));
    function h(Math) { return Math; }
    console.log(h(3));`), ['2', '3']);
    });

    it('says what has no value yet instead of giving undefined', () =>
    {
        assert.deepStrictEqual(javascript(`
    var S = RegExp;
    report(function () { return typeof S.prototype; });
    var O = Object;
    report(function () { return typeof O.fromEntries; });`), [
            "Reading 'prototype' of a built-in is not supported yet",
            "Reading the method 'fromEntries' of Object as a value is not supported yet",
        ]);
    });
});

describe('built-ins as values in .tsn', () =>
{
    const tsn = (body: string) => runProgram(`
export function main(): i32
{
${body}
    return 0 as i32;
}
`).trim().split('\n');

    it('is a value where any is expected, and calls through the name are as before', () =>
    {
        assert.deepStrictEqual(tsn(`
    function show(x: any): void { console.log(typeof x, x.name); }
    show(Math.floor);
    show(parseInt);
    show(Array);
    const m: any = Math;
    const p: any = parseInt;
    console.log(typeof m, m.floor(2.5), p("7"));
    const list: any = [1];
    console.log(list instanceof Array, list.constructor === Array);
    const alias = Math;
    console.log(alias.floor(1.5), Math.floor(1.5), parseInt("3"));`), [
            'function floor',
            'function parseInt',
            'function Array',
            'object 2 7',
            'true true',
            '1 1 3',
        ]);
    });

    it('stays an error where no any is expected', () =>
    {
        assert.throws(() => tsn(`const v = parseInt;`), /'parseInt' cannot be used as a value/);
        assert.throws(() => tsn(`const v = Array;`), /Array/);
        assert.throws(() => tsn(`const v = Object;`), /'Object' cannot be used as a value/);
    });
});
