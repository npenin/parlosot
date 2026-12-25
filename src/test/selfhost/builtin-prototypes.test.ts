/**
 * `Object.prototype` and `Function.prototype` as objects of the program: their methods are values that take any receiver.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/builtin-prototypes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** `body` as a function of a plain JavaScript module */
const javascript = (body: string) => runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `export function run() {
function report(f) { try { console.log(f()); } catch (e) { console.log(e instanceof TypeError, e.message); } }
${body}
}
` }).trim().split('\n');

describe('Object.prototype', () =>
{
    it('is one object, with its methods and its constructor', () =>
        assert.deepStrictEqual(javascript(`
    const p = Object.prototype;
    console.log(typeof p, p === Object.prototype, p.constructor === Object);
    console.log(typeof p.hasOwnProperty, p.hasOwnProperty.name, p.hasOwnProperty.length, p.toString.length);
    console.log(p.hasOwnProperty("valueOf"), p.propertyIsEnumerable("valueOf"), Object.keys(p).length);
    const O = Object;
    console.log(O.prototype === p);
    const d = Object.getOwnPropertyDescriptor(p, "toString");
    console.log(d.writable, d.enumerable, d.configurable);
    const own = Object.getOwnPropertyDescriptor(O, "prototype");
    console.log(own.writable, own.enumerable, own.configurable);`), [
            'object true true',
            'function hasOwnProperty 1 0',
            'true false 0',
            'true',
            'true false true',
            'false false false',
        ]));

    it('runs its methods on any receiver', () =>
        assert.deepStrictEqual(javascript(`
    const has = Object.prototype.hasOwnProperty;
    const o = { x: 1, valueOf: 5, hasOwnProperty: null };
    console.log(has.call(o, "x"), has.call(o, "y"), Object.prototype.hasOwnProperty.call([7], "0"), has.call("ab", "length"));
    console.log(Object.prototype.propertyIsEnumerable.call([7], "length"), Object.prototype.propertyIsEnumerable.call(o, "x"));
    console.log(Object.prototype.valueOf.call(o) === o);
    class A {}
    console.log(Object.prototype.isPrototypeOf.call(A.prototype, new A()), Object.prototype.isPrototypeOf.call(A.prototype, 1));
    console.log(Object.prototype.toLocaleString.call({ toString() { return "mine"; } }));
    report(function () { return has.call(undefined, "x"); });
    report(function () { return Object.prototype.valueOf.call(null); });`), [
            'true false true true',
            'false true',
            'true',
            'true false',
            'mine',
            'true Cannot convert undefined or null to object',
            'true Cannot convert undefined or null to object',
        ]));

    it('names the kind of its receiver', () =>
        assert.deepStrictEqual(javascript(`
    const text = Object.prototype.toString;
    let found = "";
    function add(x) { found += text.call(x).slice(8, -1) + " "; }
    add(undefined); add(null); add(true); add(1); add("s"); add([]); add({}); add(function () {});
    add(new Error("e")); add(/a/); add(new Map()); add(new Set()); add(Symbol("s")); add(new Date(0)); add(Math); add(JSON);
    console.log(found.trim());
    const own = {};
    own[Symbol.toStringTag] = "Mine";
    console.log(text.call(own), Object.prototype.toString());`), [
            'Undefined Null Boolean Number String Array Object Function Error RegExp Map Set Symbol Date Math JSON',
            '[object Mine] [object Object]',
        ]));

    it('takes and gives back a property of the program', () =>
        assert.deepStrictEqual(javascript(`
    Object.prototype.added = 4;
    console.log(Object.prototype.added, Object.keys(Object.prototype).join());
    delete Object.prototype.added;
    console.log(Object.prototype.added);`), ['4 added', 'undefined']));
});

describe('Function.prototype', () =>
{
    it('is a function, with its methods and its constructor', () =>
        assert.deepStrictEqual(javascript(`
    const p = Function.prototype;
    console.log(typeof p, p(1, 2), p.constructor === Function, p.name === "", p.length);
    console.log(p.call.name, p.call.length, p.apply.length, p.bind.length);`), [
            'function undefined true true 0',
            'call 1 2 1',
        ]));

    it('calls, applies and binds the function it is run on', () =>
        assert.deepStrictEqual(javascript(`
    function size(add) { return this.length + (add || 0); }
    const sizeOf = Function.prototype.call.bind(size);
    console.log(sizeOf("abc"), sizeOf([1], 5));
    console.log(Function.prototype.apply.call(size, "ab", [10]), Function.prototype.apply.call(size, "ab", { length: 1, 0: 20 }));
    console.log(Function.prototype.bind.call(size, "abcd", 1)());
    const has = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
    console.log(has({ a: 1 }, "a"), has({ a: 1 }, "b"));
    report(function () { return Function.prototype.call.call(1); });
    report(function () { return Function.prototype.bind.call({}); });
    report(function () { return Function.prototype.apply.call(size, "ab", 3); });`), [
            '3 6',
            '12 22',
            '5',
            'true false',
            'true Function.prototype.call was called on a value that is not a function',
            'true Function.prototype.bind was called on a value that is not a function',
            'true CreateListFromArrayLike called on non-object',
        ]));

    it('hands over null as null', () =>
        assert.deepStrictEqual(javascript(`
    function kind() { "use strict"; return this === null ? "null" : typeof this; }
    function through(f) { return [f.call(null), f.call(undefined), f.call(3)].join(); }
    console.log(through(kind));
    // (this typed as the object the function is written in)
    const held = { f: function () { "use strict"; return this === null ? "null" : "object"; }, note: "" };
    console.log(through(held.f));`), ['null,undefined,number', 'null,null,object']));
});

describe('a built-in prototype in .tsn', () =>
{
    const tsn = (body: string) => runProgram(`
export function main(): i32
{
${body}
    return 0 as i32;
}
`).trim().split('\n');

    it('is an any', () =>
        assert.deepStrictEqual(tsn(`
    const o: any = { x: 1 };
    console.log(Object.prototype.hasOwnProperty.call(o, "x"), Object.prototype.toString.call(o), Object.prototype.toString.call([1]));
    const p = Function.prototype;
    console.log(typeof p.bind);`), ['true [object Object] [object Array]', 'function']));

    it('still refuses the prototype of a built-in that has none yet', () =>
        assert.throws(() => tsn(`console.log(typeof Array.prototype);`), /prototype/));
});

describe('the modules of the built-in prototypes', () =>
{
    /** the prototype modules compiled for a program, by their IR files */
    function compiled(source: string): string[]
    {
        const dir = fs.mkdtempSync(path.join(root, 'tmp-prototype-link-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'main.js'), source);
            const build = spawnSync(process.execPath, [path.join(root, 'dist/cli.js'), path.join(dir, 'main.js'), '-c', path.join(root, 'compiler.config.json'), '-o', path.join(dir, 'out.ll')], { cwd: dir, encoding: 'utf8' });
            assert.strictEqual(build.status, 0, build.stdout + build.stderr);
            const modules = fs.readdirSync(dir).filter(name => name.endsWith('.ll'));
            assert.ok(modules.some(name => name.includes('any-members')), modules.join());
            return modules.filter(name => name.includes('prototype-'));
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }

    it('come with the program that names them, and with no other', () =>
    {
        assert.deepStrictEqual(compiled(`const o = { a: 1 }; const f = Math.floor; function show(x) { console.log(x.hasOwnProperty("a"), f(1.5), x.constructor === Object); } show(o);`), []);
        assert.strictEqual(compiled(`function show(x) { console.log(Object.prototype.hasOwnProperty.call(x, "a")); } show({ a: 1 });`).length, 1);
    });
});
