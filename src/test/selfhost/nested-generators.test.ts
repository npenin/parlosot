import assert from 'node:assert';
import { describe, test } from 'node:test';
import { runProgram } from './run-program.js';

const js = (source: string): string => runProgram(source, {}, 'main.js');

describe('generators below the top level', () =>
{
    test('a nested function* declaration and expression capture what is around them', () =>
    {
        const output = runProgram(`
import { printf } from 'std:libc';
function sum(base: number): number
{
    function* g(n: number) { yield base + n; yield base * n; }
    let total = 0;
    for (const x of g(2)) total += x;
    base = 100;
    const h = function* () { yield total; yield base; };
    for (const x of h()) total += x;
    return total;
}
export function main(): i32
{
    printf("%g %g\\n", sum(10), sum(1));
    return 0 as i32;
}
`);
        // 10: 12 + 20, then 32 + 100; 1: 3 + 2, then 5 + 100
        assert.strictEqual(output, '164 110\n');
    });

    test('in blocks, in another generator, and two of one name', () =>
    {
        const output = runProgram(`
function* outer(k: number)
{
    function* inner(n: number) { yield n + k; yield n - k; }
    for (const x of inner(10)) yield x;
    if (k > 0) { function* inner() { yield 'again'; } for (const s of inner()) console.log(s); }
}
export function main(): i32
{
    for (const x of outer(3)) console.log(x);
    { let b = 5; function* g() { yield b; b = 6; yield b; } for (const x of g()) console.log(x); }
    return 0 as i32;
}
`);
        assert.strictEqual(output, '13\n7\nagain\n5\n6\n');
    });

    test('a generator method reads this: instance, static and Symbol.iterator', () =>
    {
        const output = runProgram(`
class Range
{
    constructor(public from: number, public to: number) { }
    *values(step: number) { for (let i = this.from; i <= this.to; i += step) yield i; }
    *[Symbol.iterator]() { yield* this.values(1); }
    static *letters() { yield 'a'; yield 'b'; }
    total(): number { let sum = 0; for (const x of this.values(1)) sum += x; return sum; }
}
export function main(): i32
{
    const r = new Range(1, 4);
    console.log(r.total());
    for (const x of r.values(2)) console.log(x);
    for (const x of r) console.log(x);
    for (const s of Range.letters()) console.log(s);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '10\n1\n3\n1\n2\n3\n4\na\nb\n');
    });

    test('in an object literal, and next() by hand', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const o = { z: 3, *g() { yield 1; yield this.z; } };
    for (const x of o.g()) console.log(x as number);
    const it = o.g();
    console.log(it.next().value as number, it.next().done, it.next().done);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '1\n3\n1 false true\n');
    });

    test('plain JavaScript', () =>
    {
        const output = js(`
function outer(k) {
  var h = function*(a) { yield a + k; yield a; };
  var it = h(1);
  console.log(it.next().value, it.next().value, it.next().done);
  class C { *m(a) { yield 5 + a; yield k; } static *s() { yield 7; } }
  for (var x of new C().m(1)) console.log(x);
  for (var y of C.s()) console.log(y);
  const o = { z: 3, *g() { yield this.z; } };
  for (var w of o.g()) console.log(w);
}
export function main() { outer(2); return 0; }
`);
        assert.strictEqual(output, '3 1 true\n6\n2\n7\n3\n');
    });

    test('two modules of one file name, a generic class, a native class, and yield this', () =>
    {
        const output = runProgram(`
import { printf } from 'std:libc';
import { a, K } from './x/util.js';
import { b } from './y/util.js';
class Box<T> { constructor(public v: T) { } *items() { yield this.v; } }
native class N { v: i32; constructor(v: i32) { this.v = v; } *items() { yield this.v; } }
class T { n: number = 3; *me() { yield this; } }
export function main(): i32
{
    console.log(a(), b());
    for (const x of new K().items()) console.log(x);
    for (const x of new Box(2).items()) console.log(x);
    for (const x of new Box('s').items()) console.log(x);
    for (const x of new N(4 as i32).items()) printf("%d\\n", x);
    for (const x of new T().me()) console.log(x.n);
    return 0 as i32;
}
`, {
            'x/util.tsn': `export function a(): number { function* g() { yield 1; } let s = 0; for (const x of g()) s += x; return s; }
export class K { *items() { yield 'k'; } }`,
            'y/util.tsn': `export function b(): string { function* g() { yield 'two'; } for (const x of g()) return x; return ''; }`,
        });
        assert.strictEqual(output, '1 two\nk\n2\ns\n4\n3\n');
    });

    test('a .tsn generator that yields a local class keeps its type, whether the class captures or not', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    let base = 10;
    class Plain { n: number = 1; }
    class Cap { n: number = 2; get() { return this.n + base; } }
    function* g() { yield new Plain(); }
    function* h() { yield new Cap(); }
    for (const x of g()) console.log(x.n);
    for (const x of h()) console.log(x.n, x.get());
    return 0 as i32;
}
`);
        assert.strictEqual(output, '1\n2 12\n');
    });

    test('async function* says it is not supported', () =>
    {
        assert.throws(() => js(`async function* g() { yield 2; }\nexport function main() { g(); }\n`), /'async function\*' is not supported yet/);
    });
});
