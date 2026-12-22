/**
 * Objects held as `any` turned into text and numbers (ECMAScript OrdinaryToPrimitive): their own `toString` and `valueOf`, in the
 * order the conversion asks for.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/object-to-primitive.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** a plain JavaScript program: its top-level `var`s are `any` */
const javascript = (source: string) => runProgram(source, {}, 'main.js').trim().split('\n');

const typed = (body: string, declarations = '') => runProgram(`
${declarations}
export function main(): i32
{
${body}
    return 0 as i32;
}
`).trim().split('\n');

describe('an object converted to text', () =>
{
    it('calls the function the object holds as `toString`', () =>
    {
        assert.deepStrictEqual(javascript(`
var o = { toString: function () { return 'mine'; } };
console.log(String(o));
console.log('' + o);
console.log(o + '');
console.log(\`\${o}\`);
console.log([o].join());
console.log([o, 'x', o].join('-'));
var keyed = {};
keyed[o] = 1;
console.log(Object.keys(keyed)[0], keyed.mine, keyed[o]);`),
        ['mine', 'mine', 'mine', 'mine', 'mine', 'mine-x-mine', 'mine 1 1']);
    });

    it('finds it on the class, a base class or a subclass, and gives it the object as `this`', () =>
    {
        assert.deepStrictEqual(javascript(`
class A { n = 3; toString() { return 'A' + this.n; } }
class B extends A { }
class C extends A { toString() { return 'C' + super.toString(); } }
var list = [new A(), new B(), new C()];
for (var i = 0; i < 3; i++) console.log(String(list[i]), '' + list[i]);
var holder = { name: 'held', toString: function () { return this.name; } };
var child = Object.create(holder);
child.name = 'child';
console.log(String(holder), String(child));
function make(text) { var kept = 'closed over'; return { toString: function () { return text + ' ' + kept; } }; }
var made = make('it');
console.log(String(made));`),
        ['A3 A3', 'A3 A3', 'CA3 CA3', 'held child', 'it closed over']);
    });

    it('works in a typed module, where only the box is `any`', () =>
    {
        assert.deepStrictEqual(typed(`
    const p: any = new Point(1, 2);
    const u: unknown = new Point(3, 4);
    console.log(String(p), "" + p, \`\${p}\`);
    console.log(String(u));`, `
class Point
{
    x: number;
    y: number;
    constructor(x: number, y: number) { this.x = x; this.y = y; }
    toString(): string { return "(" + this.x + ", " + this.y + ")"; }
}`), ['(1, 2) (1, 2) (1, 2)', '(3, 4)']);
    });

    it('sorts objects by their text when no comparator is given', () =>
    {
        assert.deepStrictEqual(javascript(`
function named(text) { return { toString: function () { return text; } }; }
var list = [named('c'), named('a'), named('b')];
list.sort();
console.log(list.join());`),
        ['a,b,c']);
    });

    it('converts what `toString` gives, when that is a primitive but no text', () =>
    {
        assert.deepStrictEqual(javascript(`
var five = { toString: function () { return 5; } };
var no = { toString: function () { return false; } };
var absent = { toString: function () { } };
console.log(String(five), String(no), String(absent));
console.log(five + 1, '' + no);`),
        ['5 false undefined', '6 false']);
    });

    it('still reads as [object Object] without one', () =>
    {
        assert.deepStrictEqual(javascript(`
var plain = {};
class Empty { }
var empty = new Empty();
console.log(String(plain), '' + plain, plain + 1, String(empty));`),
        ['[object Object] [object Object] [object Object]1 [object Object]']);
    });
});

describe('the order of `toString` and `valueOf`', () =>
{
    it('is `toString` first for text, `valueOf` first for `+` and numbers', () =>
    {
        assert.deepStrictEqual(javascript(`
var both = { valueOf: function () { return 7; }, toString: function () { return 'seven'; } };
console.log(String(both), \`\${both}\`, [both].join());
console.log('' + both, both + '', both + 1, 1 + both, both + both);
console.log(Number(both), both < 8, both > 8, both <= 7);
var keyed = {};
keyed[both] = 1;
console.log(Object.keys(keyed)[0]);`),
        ['seven seven seven', '7 7 8 8 14', '7 true false true', 'seven']);
    });

    it('goes on to the other when the first gives an object or is no function', () =>
    {
        assert.deepStrictEqual(javascript(`
var viaValue = { toString: function () { return {}; }, valueOf: function () { return 'value'; } };
var viaText = { valueOf: function () { return {}; }, toString: function () { return '12'; } };
var notCallable = { toString: undefined, valueOf: function () { return 'v'; } };
console.log(String(viaValue), String(notCallable));
console.log('' + viaText, Number(viaText), viaText + 1);
var onlyText = { toString: function () { return '3'; } };
console.log(Number(onlyText), onlyText < 4);
var onlyValue = { valueOf: function () { return 1; } };
console.log(String(onlyValue), '' + onlyValue, onlyValue + 1);
var a = { toString: function () { return 'a'; } };
var b = { toString: function () { return 'b'; } };
console.log(a < b, b < a);`),
        ['value v', '12 12 121', '3 true', '[object Object] 1 2', 'true false']);
    });

    it('is a TypeError when neither gives a primitive', () =>
    {
        assert.deepStrictEqual(javascript(`
var neither = { toString: function () { return {}; }, valueOf: function () { return {}; } };
function attempt(convert) {
    try { convert(); console.log('no error'); }
    catch (error) { console.log(error instanceof TypeError); }
}
attempt(function () { return String(neither); });
attempt(function () { return '' + neither; });
attempt(function () { return neither + 1; });
attempt(function () { return Number(neither); });
attempt(function () { return [neither].join(); });`),
        ['true', 'true', 'true', 'true', 'true']);
    });

    it('lets what the function throws through', () =>
    {
        assert.deepStrictEqual(javascript(`
var failing = { toString: function () { throw 'thrown text'; }, valueOf: function () { throw 'thrown value'; } };
function attempt(convert) {
    try { convert(); console.log('no error'); }
    catch (error) { console.log(error); }
}
attempt(function () { return String(failing); });
attempt(function () { return '' + failing; });
attempt(function () { return Number(failing); });
attempt(function () { return ['x', failing].join(); });
var fine = { toString: function () { return 'fine'; } };
console.log(String(fine));`),
        ['thrown text', 'thrown value', 'thrown value', 'thrown text', 'fine']);
    });
});

describe('other values held as `any`', () =>
{
    it('an array is its elements joined, absent ones empty', () =>
    {
        assert.deepStrictEqual(javascript(`
var o = { toString: function () { return 'mine'; } };
var list = [1, undefined, null, [2, [3, 'x']], o, true];
console.log(String(list));
console.log('' + list);
console.log(list + '!');
var none = [];
console.log('[' + none + ']');
var words = ['a', 'b'];
console.log(String(words), \`\${words}\`);
var one = [5];
console.log(Number(one), one < 6);`),
        ['1,,,2,3,x,mine,true', '1,,,2,3,x,mine,true', '1,,,2,3,x,mine,true!', '[]', 'a,b a,b', '5 true']);
    });

    it('an array that holds itself ends', () =>
    {
        assert.deepStrictEqual(javascript(`
var loop = [1];
loop.push(loop);
loop.push(2);
console.log(String(loop));`),
        ['1,,2']);
    });

    it('a typed array of numbers and booleans reads its own slots', () =>
    {
        assert.deepStrictEqual(typed(`
    const numbers: number[] = [1, 2.5];
    const flags: boolean[] = [true, false];
    const nested: number[][] = [[1, 2], [3]];
    const a: any = numbers;
    const b: any = flags;
    const c: any = nested;
    console.log(String(a), String(b), String(c));`), ['1,2.5 true,false 1,2,3']);
    });

    it('collections, symbols and BigInts read as before', () =>
    {
        assert.deepStrictEqual(javascript(`
var map = new Map();
var set = new Set();
var symbol = Symbol('s');
var nothing = null;
var absent;
var big = BigInt(12);
console.log(String(map), String(set), String(symbol));
console.log(String(nothing), String(absent), String(big));
console.log('' + nothing, '' + absent, '' + big, 1 + nothing);`),
        ['[object Map] [object Set] Symbol(s)', 'null undefined 12', 'null undefined 12 1']);
    });

    it('a function, a class or an array with a `toString` of its own uses it', () =>
    {
        assert.deepStrictEqual(javascript(`
var f = function () { };
f.toString = function () { return 'fn'; };
class S { static toString() { return 'static'; } }
var s = S;
var list = [1, 2];
list.toString = function () { return 'own array'; };
console.log(String(f), String(s), String(list), '' + list);`),
        ['fn static own array own array']);
    });

    it('`Symbol.toPrimitive` comes first and is told the hint', () =>
    {
        assert.deepStrictEqual(javascript(`
var o = { [Symbol.toPrimitive]: function (hint) { return hint; }, toString: function () { return 'unused'; } };
console.log(String(o), '' + o, \`\${o}\`);
var n = { [Symbol.toPrimitive](hint) { return hint === 'number' ? 42 : hint; } };
console.log(Number(n), n < 43, n + 1);`),
        ['string default string', '42 true default1']);
    });
});
