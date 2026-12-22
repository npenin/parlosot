import assert from 'node:assert';
import { describe, test } from 'node:test';
import { runProgram } from './run-program.js';

const js = (source: string, files: Record<string, string> = {}): string => runProgram(source, files, 'main.js');

// (the expected output of each program is what Node prints for it)
describe('the top-level variables of a .js script are visible to its functions', () =>
{
    test('var, let and const, read and written by functions', () =>
    {
        assert.strictEqual(js(`
var outer = 'x'; const k = 3; let count = 1;
function read() { return outer + k; }
function bump() { count = count + 1; return count; }
console.log(read());
bump();
console.log(count);
outer = 'y';
console.log(read());
count = 10;
console.log(bump(), count);
`), 'x3\n2\ny3\n11 11\n');
    });

    test('a closure made inside a function', () =>
    {
        assert.strictEqual(js(`
var outer = 'x';
function make(t) { return { f: function () { return t + outer; } }; }
console.log(make('a').f());
outer = 'y';
console.log(make('b').f());
`), 'ax\nby\n');
    });

    test('class methods, static ones too', () =>
    {
        assert.strictEqual(js(`
let n = 5;
class A
{
    get() { return n; }
    put(v) { n = v; }
    static next() { return n + 1; }
}
console.log(new A().get());
new A().put(9);
console.log(n, A.next());
`), '5\n9 10\n');
    });

    test('a function before the variable, whose value is given where it is declared', () =>
    {
        assert.strictEqual(js(`
function f() { return later + 1; }
let trace = '';
function add(s) { trace = trace + s; return s; }
let later = 3;
const a = add('a');
console.log(f());
const b = add('b');
later = 10;
console.log(f(), trace, a + b);
const g = () => last;
let last = 1;
console.log(g());
last = 2;
console.log(g());
`), '4\n11 ab ab\n1\n2\n');
    });

    test('a function, a closure, a method and the script share one variable', () =>
    {
        assert.strictEqual(js(`
let c = 0;
const inc = () => { c++; return c; };
function plain() { c += 10; return c; }
class K { bump() { c = c + 100; } }
inc(); plain(); new K().bump(); c++;
console.log(c, inc(), plain(), c);
let only = 1;
const incOnly = () => { only++; };
incOnly(); incOnly(); only++;
console.log(only);
`), '112 113 123 123\n4\n');
    });

    test('a variable that holds values of any type', () =>
    {
        assert.strictEqual(js(`
var v;
function show() { console.log(v); }
function put(x) { v = x; }
show();
put(1); show();
put('s'); show();
put({ a: 1 }); console.log(v.a);
put(null); show();
put(true); show();
`), 'undefined\n1\ns\n1\nnull\ntrue\n');
    });

    test('objects, arrays, maps, functions and destructured variables', () =>
    {
        assert.strictEqual(js(`
const o = { a: 1, inner: { b: 'b' } }; const arr = [1, 2, 3]; const m = new Map(); let flag = false; let d = 1.5;
const [p, q] = [4, 5]; const { a, inner } = o; let r = 1, s = 'two';
let cb = function () { return 'one'; };
function f() { o.a++; arr.push(4); m.set('k', o.a); flag = !flag; d *= 2; return p + q + a + inner.b + r + s + cb(); }
console.log(f());
cb = () => 'other';
console.log(f());
console.log(o.a, arr.length, m.get('k'), flag, d);
`), '10b1twoone\n10b1twoother\n3 5 3 false 6\n');
    });

    test('let and const of a block or a loop stay local to it, var does not', () =>
    {
        assert.strictEqual(js(`
let n = 1;
function get() { return n; }
{ let n = 2; n++; console.log(n, get()); }
{ let n = 'text'; const g = () => n; console.log(g(), get()); }
for (let n = 10; n < 12; n++) { console.log(n, get()); }
for (const n of [7, 8]) { console.log(n, get()); }
if (get() === 1) { const n = 'in'; console.log(n); }
console.log(n, get());
{ var x = 1; }
for (var i = 0; i < 3; i++) { var last = i; }
function sum() { return x + i + last; }
console.log(sum());
i = 10;
console.log(sum());
`), '3 1\ntext 1\n10 1\n11 1\n7 1\n8 1\nin\n1 1\n6\n13\n');
    });

    test('the variable of a loop hides the one of the script only in the loop', () =>
    {
        assert.strictEqual(js(`
for (let i = 0; i < 2; i++) { console.log(i); }
function f() { return i + '!'; }
let i = 's';
console.log(f());
for (let i = 5; i < 6; i++) { console.log(i, f()); }
console.log(i, f());
let unused = 5;
for (let unused = 0; unused < 2; unused++) { }
console.log(unused);
function inside() { let n = 5; for (let n = 0; n < 2; n++) { } return n; }
console.log(inside());
`), '0\n1\ns!\n5 s!\ns s!\n5\n5\n');
    });

    test('parameters and locals hide the variable, and names of C functions are free', () =>
    {
        assert.strictEqual(js(`
let x = 'top'; let y = 'topy';
function p(x) { return x; }
function l() { let x = 'local'; { let y = 'in'; x += y; } return x + y; }
console.log(p('arg'), l(), x);
const h = (x) => x + y;
console.log(h('q'));
let malloc = 1; const printf = 'p'; let puts = 2; let calloc = 3; const main = 7; let $a = 4;
function f() { malloc++; return malloc + printf + puts + calloc + main + $a; }
console.log(f());
`), 'arg localintopy top\nqtopy\n2p2374\n');
    });

    test('two modules with a variable of the same name', () =>
    {
        assert.strictEqual(js(`
import { bump, show } from './other.js';
let count = 100;
function mine() { return ++count; }
bump(); bump();
console.log(mine());
show();
console.log(count);
`, { 'other.js': `
let count = 1;
export function bump() { count++; }
export function show() { console.log(count); }
` }), '101\n3\n101\n');
    });

    test('a value held only by such a variable survives collections', () =>
    {
        // the loop allocates far more than the heap starts with (several collections)
        assert.strictEqual(js(`
let kept = { name: 'kept' + 1, next: { list: ['a' + 1, 'b' + 2] } };
var any;
function fill() { any = { text: 'any' + 1 }; }
function churn() { let total = 0; for (let i = 0; i < 2000000; i++) { const o = { a: 'x' + i, b: [i] }; total += o.b.length; } return total; }
function read() { return kept.name + kept.next.list[0] + kept.next.list[1] + any.text; }
fill();
console.log(churn());
console.log(read());
`), '2000000\nkept1a1b2any1\n');
    });
});
