/**
 * Where a prototype chain ends: at `Object.prototype`, once the program has that object, but not for `Object.create(null)`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/prototype-chain-end.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** `body` as a function of a plain JavaScript module */
const javascript = (body: string) => runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `
function report(f) { try { console.log(f()); } catch (e) { console.log(e instanceof TypeError, e.message); } }
export function run() {
${body}
}
` }).trim().split('\n');

describe('the end of a prototype chain', () =>
{
    it('sees what the program adds to, changes in and removes from Object.prototype', () =>
        assert.deepStrictEqual(javascript(`
    class A {}
    function read(o) { return o.added; }
    const plain = { x: 1 }, made = new A(), bare = Object.create(null);
    console.log(read(plain), read(made), read(bare));
    Object.prototype.added = 1;
    console.log(read(plain), read(made), read(bare), "added" in plain, "added" in bare);
    Object.prototype.added = 2;
    console.log(read(plain), read(made), read(bare), plain.hasOwnProperty("added"));
    plain.added = 3;
    console.log(read(plain), read(made), Object.prototype.added);
    delete Object.prototype.added;
    console.log(read(plain), read(made), read(bare), "added" in made);
    const key = "ad" + "ded";
    Object.prototype[key] = 4;
    console.log(made[key], bare[key]);
    delete Object.prototype[key];`), [
            'undefined undefined undefined',
            '1 1 undefined true false',
            '2 2 undefined false',
            '3 2 2',
            '3 undefined undefined false',
            '4 undefined',
        ]));

    it('calls an accessor there with the object, and refuses a write it makes read-only', () =>
        assert.deepStrictEqual(javascript(`
    let seen = 0;
    Object.defineProperty(Object.prototype, "twice", { get: function () { return this.x * 2; }, set: function (v) { seen = v + this.x; }, configurable: true });
    Object.defineProperty(Object.prototype, "fixed", { value: 1, configurable: true });
    const o = { x: 4 };
    function read(o) { return o.twice; }
    console.log(read(o), read(o));
    o.twice = 6;
    console.log(seen, Object.keys(o).join());
    report(function () { "use strict"; const a = { y: 1 }; a.fixed = 2; return a.fixed; });
    const bare = Object.create(null);
    bare.fixed = 5;
    console.log(bare.fixed);
    delete Object.prototype.twice;
    delete Object.prototype.fixed;`), [
            '8 8',
            '10 x',
            "true Cannot assign to read only property 'fixed' of object",
            '5',
        ]));

    it('gives the methods as values, and leaves the text of an object, an array and a function as it is', () =>
        assert.deepStrictEqual(javascript(`
    const p = Object.prototype;
    function method(o) { return o.hasOwnProperty === p.hasOwnProperty; }
    console.log(method({}), method([]), method(function () {}), typeof Object.create(null).hasOwnProperty);
    console.log(String({}), String([1, 2]), "" + { toString() { return "mine"; } }, String(new Error("e")).length > 0);
    console.log({ a: 1 }, [1], Object.keys({ a: 1 }).join());
    report(function () { return Object.create(null).hasOwnProperty("x"); });
    console.log({ a: 1 }.toString(), ({}).valueOf !== undefined);
    console.log({} instanceof Object, p.isPrototypeOf({}), p.isPrototypeOf([]), p.isPrototypeOf(Object.create(null)), p.isPrototypeOf(p), p.isPrototypeOf(1));`), [
            'true true true undefined',
            '[object Object] 1,2 mine true',
            "{ a: 1 } [ 1 ] a",
            'true hasOwnProperty is not a function',
            '[object Object] true',
            'true true true false false false',
        ]));
});

describe('Object.getPrototypeOf', () =>
{
    it('gives Object.prototype, a class prototype, Function.prototype and null', () =>
        assert.deepStrictEqual(javascript(`
    class A {}
    class B extends A {}
    const of = Object.getPrototypeOf;
    const o = { a: 1 };
    console.log(Object.getPrototypeOf(o) === Object.prototype, Object.getPrototypeOf(Object.prototype) === null, Object.getPrototypeOf(Object.create(null)) === null);
    console.log(Object.getPrototypeOf(new B()) === B.prototype, Object.getPrototypeOf(B.prototype) === A.prototype, Object.getPrototypeOf(A.prototype) === Object.prototype);
    console.log(Object.getPrototypeOf(function () {}) === Function.prototype, Object.getPrototypeOf(Function.prototype) === Object.prototype, Object.getPrototypeOf(Object) === Function.prototype);
    console.log(Object.getPrototypeOf(Object.create(o)) === o, Object.getPrototypeOf(Object.create(Object.prototype)) === Object.prototype);
    console.log(of(o) === Object.prototype);
    report(function () { return Object.getPrototypeOf(null); });
    report(function () { return Object.getPrototypeOf(new Uint8Array(1)); });`), [
            'true true true',
            'true true true',
            'true true true',
            'true true',
            'true',
            'true Cannot convert undefined or null to object',
            'false Object.getPrototypeOf of this kind of value is not supported yet',
        ]));
});

describe('the prototype of a built-in under another name', () =>
{
    it('is the same object, read before or after the name itself is used', () =>
        assert.deepStrictEqual(javascript(`
    const O = Object, F = Function;
    const p = O.prototype;
    console.log(typeof p.toString, p === Object.prototype, F.prototype === Function.prototype);`), ['function true true']));

    it('is there when the program never writes the name', () =>
        assert.deepStrictEqual(javascript(`
    const O = Object;
    O.prototype.extra = 7;
    const o = {};
    function read(x) { return x.extra; }
    console.log(read(o), O.getPrototypeOf(o) === O.prototype);`), ['7 true']));
});
