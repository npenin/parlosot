import assert from 'node:assert';
import { describe, test } from 'node:test';
import { runProgram } from './run-program.js';

const js = (source: string): string => runProgram(source, {}, 'main.js');

describe('the top-level statements of a .js file are the program', () =>
{
    test('a function and a statement calling it', () =>
    {
        assert.strictEqual(js(`
function f() { console.log('called'); }
f();
`), 'called\n');
    });

    test('a call before the function it calls', () =>
    {
        assert.strictEqual(js(`
f();
function f() { console.log('hoisted'); }
`), 'hoisted\n');
    });

    test('a class and statements using it', () =>
    {
        assert.strictEqual(js(`
class A
{
    n = 0;
    constructor(n) { this.n = n; }
    hi() { console.log('n', this.n); }
}
const a = new A(3);
a.hi();
class Empty { }
console.log(a instanceof Empty);
`), 'n 3\nfalse\n');
    });

    test('statements before, between and after the declarations run in order', () =>
    {
        assert.strictEqual(js(`
console.log('before');
function f() { console.log('called'); }
console.log('between');
class B { hi() { return 'hi'; } }
f();
console.log(new B().hi());
function g(a) { return a + 1; }
console.log(g(1));
console.log('last');
`), 'before\nbetween\ncalled\nhi\n2\nlast\n');
    });

    test('declarations after statements that branch', () =>
    {
        assert.strictEqual(js(`
if (Math.max(1, 2) === 2) { console.log('if'); }
function f() { console.log('called'); }
for (let i = 0; i < 2; i++) { f(); }
class B { hi() { return 'hi'; } }
try { console.log(new B().hi()); throw new Error('x'); } catch (e) { console.log('caught'); }
function last() { console.log('last'); }
last();
`), 'if\ncalled\ncalled\nhi\ncaught\nlast\n');
    });

    test('functions in blocks and in functions', () =>
    {
        assert.strictEqual(js(`
{ function f() { console.log('in block'); } f(); }
function outer() { function inner() { console.log('inner'); } inner(); }
outer();
{ let q = 1; console.log(q); }
console.log('last');
`), 'in block\ninner\n1\nlast\n');
    });

    test('a function given to a function', () =>
    {
        assert.strictEqual(js(`
function apply(g) { return g(); }
function h() { console.log('named'); return 1; }
apply(h);
apply(function () { console.log('expression'); return 1; });
apply(() => { console.log('arrow'); return 1; });
`), 'named\nexpression\narrow\n');
    });

    test('only declarations: nothing runs', () =>
    {
        assert.strictEqual(js(`
function f() { console.log('called'); }
class A { hi() { console.log('hi'); } }
`), '');
    });

    test('timers and promises run before the program ends', () =>
    {
        assert.strictEqual(js(`
function later() { console.log('later'); }
setTimeout(later, 5);
Promise.resolve(1).then(v => console.log('promise'));
async function f() { await null; console.log('after await'); }
f();
console.log('sync');
`).split('\n').sort().join(), ',after await,later,promise,sync');
    });

    test('a main function of its own is the entry point', () =>
    {
        assert.strictEqual(js(`
function f() { console.log('called'); }
export function main() { f(); return 0; }
`), 'called\n');
    });

    test('statements next to a main function run before it', () =>
    {
        assert.strictEqual(js(`
function f() { console.log('called'); }
f();
export function main() { console.log('main'); return 0; }
console.log('last');
`), 'called\nlast\nmain\n');
    });
});
