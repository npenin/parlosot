/**
 * Own properties on arrays, RegExps, `Date`, `Map`, `Set`, errors and functions, known only at run time: writes, `[k] =`, `delete`,
 * `Object.defineProperty` and descriptor reads all find the same place, as in JavaScript.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/extra-properties.test.js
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
function put(o, k, v) { o[k] = v; return o[k]; }
function show(o, k) {
    var d = Object.getOwnPropertyDescriptor(o, k);
    console.log(d === undefined ? "none" : d.value + " " + d.writable + " " + d.enumerable + " " + d.configurable);
}
${body}
}
` }).trim().split('\n');

describe('own properties of arrays', () =>
{
    it('writes, reads, lists and deletes them', () =>
    {
        assert.deepStrictEqual(javascript(`
    var a = [1, 2];
    a.x = 5;
    put(a, "y", 6);
    console.log(a.x, a.y, a["x"], a.length);
    console.log(Object.keys(a).join());
    console.log(a.hasOwnProperty("x"), a.hasOwnProperty("z"), a.z);
    delete a.x;
    console.log(a.x, a.hasOwnProperty("x"), Object.keys(a).join());
    a.join = function () { return "own"; };
    console.log(a.join(), typeof a.join);`),
            ['5 6 5 2', '0,1,x,y', 'true false undefined', 'undefined false 0,1,y', 'own function']);
    });

    it('answers `in`, and hands an accessor the array', () =>
    {
        assert.deepStrictEqual(javascript(`
    var a = [1, 2];
    a.x = 1;
    console.log("x" in a, "y" in a, "0" in a, "2" in a, "length" in a);
    function define(o) { Object.defineProperty(o, "first", { get: function () { return this === o; }, configurable: true }); }
    define(a);
    report(function () { return a.first + " " + put([], "k", 1); });
    console.log(put(a, -1, 3), a.length);
    function f() {}
    f.q = 1;
    console.log(Object.keys(f).join());`),
            ['true false true false true', 'true 1', '3 2', 'q']);
    });

    it('refuses a length it cannot hold, and copies a pattern for `RegExp(re)`', () =>
    {
        assert.deepStrictEqual(javascript(`
    var a = [];
    report(function () { Object.defineProperty(a, "length", { value: 4294967294 }); });
    report(function () { return put(a, 4000000000, 1); });
    const re = /ab/;
    console.log(RegExp(re).source);`),
            ['An array of this length is not supported yet', 'An array of this length is not supported yet', 'ab']);
    });

    it('takes an index or `length` as the element or the size', () =>
    {
        assert.deepStrictEqual(javascript(`
    var a = [1, 2, 3];
    put(a, "0", 7);
    put(a, "3", 8);
    console.log(a.join(), a.length);
    function size(o, n) { o.length = n; return o.join(); }
    console.log(size(a, 2), a.length);
    report(function () { delete a[0]; return "deleted"; });
    report(function () { delete a.length; return "deleted"; });`),
            ['7,2,3,8 4', '7,2 2', "Cannot delete property '0' of #<Object>", "Cannot delete property 'length' of #<Object>"]);
    });

    it('defines and describes them', () =>
    {
        assert.deepStrictEqual(javascript(`
    var a = [1, 2];
    Object.defineProperty(a, "p", { value: 3 });
    console.log(a.p, Object.keys(a).join());
    show(a, "p");
    show(a, "0");
    show(a, "length");
    show(a, "q");
    Object.defineProperty(a, 1, { value: 9 });
    Object.defineProperty(a, "length", { value: 1 });
    console.log(a.join(), a.length);
    report(function () { Object.defineProperty(a, 0, { value: 1, writable: false }); return "defined"; });
    report(function () { a.p = 4; return "written"; });`),
            [
                '3 0,1', '3 false false false', '1 true true true', '2 true false false', 'none', '1 1',
                "Defining the element '0' of an array with other attributes is not supported yet",
                "Cannot assign to read only property 'p' of object",
            ]);
    });
});

describe('own properties of other objects', () =>
{
    it('keeps them on a RegExp, a Map and a Set', () =>
    {
        assert.deepStrictEqual(javascript(`
    var r = /b/;
    r.x = 1;
    Object.defineProperty(r, "p", { value: 2 });
    console.log(r.x, r.p, Object.keys(r).join(), r.hasOwnProperty("x"));
    delete r.x;
    console.log(r.x);
    var m = new Map();
    m.x = 3;
    m.set("k", 1);
    console.log(m.x, m.get("k"), m.size, Object.keys(m).join());
    show(m, "x");
    var s = new Set();
    put(s, "y", 4);
    console.log(s.y, s.size);`),
            ['1 2 x true', 'undefined', '3 1 1 x', '3 true true true', '4 0']);
    });

    it('keeps them on a Date and an Error', () =>
    {
        assert.deepStrictEqual(javascript(`
    var things = [new Date(0), new Error("boom"), new TypeError("bad")];
    function fill(o) {
        o.x = 1;
        Object.defineProperty(o, "p", { value: 2, enumerable: true });
        show(o, "p");
        delete o.x;
        console.log(o.x, o.p);
    }
    for (var i = 0; i < things.length; i++) fill(things[i]);`),
            ['2 false true false', 'undefined 2', '2 false true false', 'undefined 2', '2 false true false', 'undefined 2']);
    });

    it('defines, describes, deletes and calls them on a function', () =>
    {
        assert.deepStrictEqual(javascript(`
    function f() {}
    Object.defineProperty(f, "p", { value: 1 });
    console.log(f.p);
    show(f, "p");
    f.q = 2;
    delete f.q;
    console.log(f.q);
    f.help = function (n) { return n + 1; };
    function use(o) { return o.help(1); }
    console.log(use(f));`),
            ['1', '1 false false false', 'undefined', '2']);
    });

    it('refuses a primitive', () =>
    {
        assert.deepStrictEqual(javascript(`
    function define(o) { try { Object.defineProperty(o, "x", { value: 1 }); console.log("defined"); } catch (e) { console.log(e.message); } }
    define(1);
    define("s");
    define(undefined);
    function remove(o) { try { delete o.x; console.log("deleted"); } catch (e) { console.log(e instanceof TypeError); } }
    remove(1);
    remove("s");
    remove(undefined);`),
            ['Object.defineProperty called on non-object', 'Object.defineProperty called on non-object', 'Object.defineProperty called on non-object', 'deleted', 'deleted', 'true']);
    });

    it('leaves the field of `exec` in place', () =>
    {
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const found = /b/.exec('abc');
    if (found)
        console.log(found.index, found[0]);
    return 0 as i32;
}
`).trim(), '1 b');
    });
});
