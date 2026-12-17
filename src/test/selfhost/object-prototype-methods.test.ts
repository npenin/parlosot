/**
 * The methods every value has from `Object.prototype` (`hasOwnProperty`, `propertyIsEnumerable`, `isPrototypeOf`, `toString`,
 * `valueOf`, `toLocaleString`), and objects that bring their own.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/object-prototype-methods.test.js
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
`, { 'lib.js': `export function run() {\n${body}\n}\n` }).trim().split('\n');

const typed = (body: string) => runProgram(`
export function main(): i32
{
${body}
    return 0 as i32;
}
`).trim().split('\n');

describe('Object.prototype methods on values of a JavaScript module', () =>
{
    it('hasOwnProperty tells own properties of objects, not inherited ones', () =>
    {
        assert.deepStrictEqual(javascript(`
    var obj = {};
    console.log(obj.hasOwnProperty("a"));
    obj.a = 1;
    Object.defineProperty(obj, "2", { value: 3 });
    console.log(obj.hasOwnProperty("a"), obj.hasOwnProperty(2), obj.hasOwnProperty("2"), obj.hasOwnProperty("b"));
    Object.defineProperty(obj, "hidden", { get: function () { return 1; }, configurable: true });
    console.log(obj.hasOwnProperty("hidden"), obj.hasOwnProperty("hasOwnProperty"));
    var child = Object.create(obj);
    console.log(child.hasOwnProperty("a"));
    class A { x = 1; m() {} }
    var a = new A();
    console.log(a.hasOwnProperty("x"), a.hasOwnProperty("m"), A.prototype.hasOwnProperty("m"));
    var keyed = {};
    var sym = Symbol();
    console.log(keyed.hasOwnProperty(sym));
    keyed[sym] = 0;
    console.log(keyed.hasOwnProperty(sym));`),
        ['false', 'true true true false', 'true false', 'false', 'true false true', 'false', 'true']);
    });

    it('hasOwnProperty tells the indices and length of arrays and strings', () =>
    {
        assert.deepStrictEqual(javascript(`
    function check(value) {
        console.log(value.hasOwnProperty("0"), value.hasOwnProperty(1), value.hasOwnProperty("2"), value.hasOwnProperty("01"), value.hasOwnProperty("length"));
    }
    check([7, 8]);
    check("ab");
    check(12);
    check({ 2: 1 });`),
        ['true true false false true', 'true true false false true', 'false false false false false', 'false false true false false']);
    });

    it('propertyIsEnumerable tells own enumerable properties', () =>
    {
        assert.deepStrictEqual(javascript(`
    var obj = { a: 1 };
    Object.defineProperty(obj, "p", { value: 1 });
    console.log(obj.propertyIsEnumerable("a"), obj.propertyIsEnumerable("p"), obj.propertyIsEnumerable("q"));
    var list = [1];
    console.log(list.propertyIsEnumerable("0"), list.propertyIsEnumerable("length"));`),
        ['true false false', 'true false']);
    });

    it('isPrototypeOf walks the prototype chain', () =>
    {
        assert.deepStrictEqual(javascript(`
    var base = {};
    var child = Object.create(base);
    var grandchild = Object.create(child);
    console.log(base.isPrototypeOf(grandchild), child.isPrototypeOf(base), base.isPrototypeOf(base), base.isPrototypeOf(1), base.isPrototypeOf("s"));
    class A {}
    console.log(A.prototype.isPrototypeOf(new A()));`),
        ['true false false false false', 'true']);
    });

    it('valueOf, toString and toLocaleString work on any value', () =>
    {
        assert.deepStrictEqual(javascript(`
    var obj = { a: 1 };
    console.log(obj.valueOf() === obj, obj.toString(), obj.toLocaleString());
    var list = [1, 2];
    console.log(list.valueOf() === list);
    function show(value) { console.log(value.valueOf(), value.toString()); }
    show(5);
    show("s");
    show(true);`),
        ['true [object Object] [object Object]', 'true', '5 5', 's s', 'true true']);
    });

    it('an object that has its own method of the name is the one called', () =>
    {
        assert.deepStrictEqual(javascript(`
    var obj = {
        toString: function () { return "mine"; },
        hasOwnProperty: function (k) { return "own " + k; },
        valueOf: function () { return 7; }
    };
    console.log(obj.toString(), obj.hasOwnProperty("z"), obj.valueOf(), obj.toLocaleString());
    function show(value) { console.log(value.toString()); }
    show(obj);
    show(3);
    class A { toString() { return "an A"; } }
    show(new A());`),
        ['mine own z 7 mine', 'mine', '3', 'an A']);
    });

    it('a property of the name that is no function is not replaced by the built-in', () =>
    {
        assert.deepStrictEqual(javascript(`
    var obj = { hasOwnProperty: 1 };
    try { obj.hasOwnProperty("a"); } catch (e) { console.log(e.message); }`),
        ['hasOwnProperty is not a function']);
    });
});

describe('the same on statically typed objects', () =>
{
    it('calls the built-in for a member the type does not declare', () =>
    {
        assert.deepStrictEqual(typed(`
    const o = { a: 1 };
    console.log(o.hasOwnProperty("a"), o.hasOwnProperty("b"));
    console.log(o.toString());
    try { o.missing(); } catch (e: any) { console.log(e.message); }`),
        ['true false', '[object Object]', 'missing is not a function']);
    });

    it('calls the method the type declares', () =>
    {
        assert.deepStrictEqual(typed(`
    const o = { toString: (): string => "mine" };
    console.log(o.toString());`),
        ['mine']);
    });

    it('keeps the text of an absent value', () =>
    {
        assert.deepStrictEqual(typed(`
    const map = new Map<string, number>();
    console.log(String(map.get("x")));`),
        ['undefined']);
    });
});
