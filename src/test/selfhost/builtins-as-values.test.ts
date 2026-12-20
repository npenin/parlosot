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

describe('global functions taken as values', () =>
{
    it('is a compile error for one that only exists as a call', () =>
    {
        compileError(`var f = parseInt;`, /'parseInt' cannot be used as a value yet/);
        compileError(`var f = parseFloat;`, /'parseFloat' cannot be used as a value yet/);
    });

    it('keeps the ones that have a function, and a declaration of the same name', () =>
    {
        assert.deepStrictEqual(javascript(`
    var f = isNaN;
    console.log(f(1), f("x"));
    function parseInt(x) { return x + 1; }
    var g = parseInt;
    console.log(g(1));`),
            ['false true', '2']);
    });
});
