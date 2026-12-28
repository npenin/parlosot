/**
 * Only a program that can replace the iterator of a built-in value asks, where it walks one, whether it did: the scan of iterator-reach.ts.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-iterator-reach.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExpressionType } from '../../parser/expressions/expression-type.js';
import { iteratorUse, mayReplaceIterator } from '../../compiler/plugins/ecmascript-base/iterator-reach.js';
import { runProgram } from './run-program.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** whether a program that reaches a prototype, walks an array and has `body` asks for a replaced iterator there */
function isAsked(body: string, modules: Record<string, string> = {}): boolean
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-iterator-'));
    try
    {
        for (const [name, text] of Object.entries(modules))
            fs.writeFileSync(path.join(dir, name), text);
        const file = path.join(dir, 'main.js');
        fs.writeFileSync(file, `${body}\nconst walked = () => { const xs = [1, 2]; let t = 0; for (const x of xs) t += x; const [a] = xs; return t + a; };\nconsole.log(walked());\nif (walked.length === 5) Array.prototype.x = 1;\n`);
        const build = spawnSync(process.execPath, [path.join(root, 'dist/cli.js'), file, '-c', path.join(root, 'compiler.config.json'), '-o', path.join(dir, 'main.ll')], { cwd: dir, encoding: 'utf8' });
        assert.strictEqual(build.status, 0, build.stdout + build.stderr);
        return fs.readFileSync(path.join(dir, 'main.ll'), 'utf8').includes('@ReplacedIteration.');
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('the walks of a program that reaches a built-in prototype', () =>
{
    const left: [string, string][] = [
        ['replaces another method', 'Array.prototype.slice = function () { return 1; };'],
        ['makes symbols', 'const s = Symbol("a"), t = Symbol.for("b"); console.log(typeof s, typeof t);'],
        ['reads by an index', 'const read = (o, k) => o[k]; console.log(read([1], 0));'],
        ['compares constructors and reads by an index', 'const same = (o, k) => o[k].constructor === Array; console.log(same([[1]], 0), Symbol("a").toString());'],
        ['has a class with a constructor', 'class A { k = 0; constructor(k) { this.k = k; } } const read = (o, k) => o[k]; console.log(new A(1).k, read([1], 0));'],
        ['has literals with written names', 'const p = Object.getPrototypeOf([1]); const o = { value: 1 }; console.log(typeof p, o.value);'],
        ['defines a member of a written name', 'const p = Object.getPrototypeOf([1]); const o = {}; Object.defineProperty(o, "a", { value: 1 }); console.log(typeof p, o.a);'],
        ['has a class with its own iterator', 'class R { *[Symbol.iterator]() { yield 1; } } let n = 0; for (const x of new R()) n += x; console.log(n);'],
        ['has a class with a static iterator', 'class R { static *[Symbol.iterator]() { yield 1; } } console.log(typeof R);'],
        ['asks whether there is one', 'const f = o => typeof o[Symbol.iterator] === "function"; console.log(f([1]));'],
        ['keeps the function that makes one', 'const own = [1][Symbol.iterator]; console.log(typeof own);'],
        ['asks for a prototype', 'const p = Object.getPrototypeOf([1]); console.log(typeof p);'],
    ];
    for (const [what, body] of left)
        it(`do not ask when it ${what}`, () => assert.strictEqual(isAsked(body), false));
    // (`Object.getOwnPropertySymbols` and `Object.setPrototypeOf` do not compile yet: their names count wherever they are)
    const asked: [string, string][] = [
        ['names Symbol.iterator', 'console.log(typeof Symbol.iterator);'],
        ['names it as a string', 'console.log(typeof Symbol["iterator"]);'],
        ['takes it out of Symbol', 'const { iterator } = Symbol; console.log(typeof iterator);'],
        ['reads another name of Symbol by an index', 'const S = Symbol, k = "itera" + "tor"; console.log(typeof S[k]);'],
        ['passes Symbol on', 'const f = (o, k) => o[k]; console.log(typeof f(Symbol, "itera" + "tor"));'],
        ['reads the constructor of a symbol', 'const k = "itera" + "tor"; console.log(typeof Symbol("a").constructor[k]);'],
        ['reads the keys that are symbols', 'const o = { getOwnPropertySymbols: 1 }; console.log(o.getOwnPropertySymbols);'],
        ['gives a value another prototype', 'const o = { setPrototypeOf: 1 }; console.log(o.setPrototypeOf);'],
        ['writes the member', 'const f = (o, v) => { o[Symbol.iterator] = v; }; console.log(typeof f);'],
        ['writes it by a pattern', 'const f = (o, v) => { [o[Symbol.iterator]] = [v]; }; console.log(typeof f);'],
        ['deletes it', 'const f = o => { delete o[Symbol.iterator]; }; console.log(typeof f);'],
        ['defines it', 'const f = (o, d) => { Object.defineProperty(o, Symbol.iterator, d); }; console.log(typeof f);'],
        ['has it in a literal', 'const o = { *[Symbol.iterator]() { yield 1; } }; console.log(typeof o);'],
        ['has it as a field of a class', 'class R { [Symbol.iterator] = 1; } console.log(typeof new R());'],
        ['has it in a class with a base', 'class B { } class R extends B { *[Symbol.iterator]() { yield 1; } } console.log(typeof new R());'],
        ['keeps the key', 'const k = Symbol.iterator; console.log(typeof k);'],
        ['passes the key on', 'const f = k => typeof k; console.log(f(Symbol.iterator));'],
        ['reads the key by Reflect', 'const k = Reflect.get(Symbol, ["itera", "tor"].join("")); console.log(typeof k);'],
        ['reads the key by its descriptor', 'const k = Object.getOwnPropertyDescriptor(Symbol, ["itera", "tor"].join("")).value; console.log(typeof k);'],
        ['may define next by a name', 'const p = Object.getPrototypeOf([1].values()), k = ["ne", "xt"].join(""); const f = d => Object.defineProperty(p, k, d); console.log(typeof f);'],
        ['may write next by Reflect', 'const p = Object.getPrototypeOf([1].values()), k = ["ne", "xt"].join(""); const f = d => Reflect.set(p, k, d); console.log(typeof f);'],
        ['may copy next from a literal', 'const p = Object.getPrototypeOf([1].values()), k = ["ne", "xt"].join(""); const f = d => Object.assign(p, { [k]: d }); console.log(typeof f);'],
        ['names next and asks for a prototype', 'const p = Object.getPrototypeOf([1].values()); p.next = () => ({ done: true });'],
        ['may write next by an index', 'const p = Object.getPrototypeOf([1].values()), k = "ne" + "xt"; p[k] = () => ({ done: true });'],
    ];
    for (const [what, body] of asked)
        it(`ask when it ${what}`, () => assert.strictEqual(isAsked(body), true));
    // (`x[Symbol.iterator]()` does not compile in JavaScript yet: the scan itself)
    it('do not ask when it only calls an iterator', () =>
    {
        const name = (text: string) => ({ type: ExpressionType.ParameterExpression, name: text });
        const key = () => ({ type: ExpressionType.MemberExpression, source: name('Symbol'), member: { type: ExpressionType.ConstantExpression, value: 'iterator' } });
        const uses = (expression: object): number => iteratorUse({ statements: [{ statementKind: 'expression', expression }] } as never);
        assert.strictEqual(mayReplaceIterator(uses({ type: ExpressionType.CallExpression, source: name('x'), method: key(), arguments: [] })), false);
        assert.strictEqual(mayReplaceIterator(uses({ type: ExpressionType.CallExpression, source: name('x'), method: key(), arguments: [key()] })), true);
    });
    it('ask when two modules only can together', () => assert.strictEqual(isAsked('import { read } from "./read.js"; import { S } from "./symbol.js"; console.log(typeof read(S, "itera" + "tor"));',
        { 'read.js': 'export const read = (o, k) => o[k];', 'symbol.js': 'export const S = Symbol;' }), true));
    // (were one of these to give something, the scan would have to count it)
    it('a name worked out when the program runs leads to no built-in', () => assert.strictEqual(runProgram(`
const c = ['constr', 'uctor'].join('');
const o = {}, s = Symbol('a'), read = (v, k) => v[k];
console.log(typeof o[c], typeof read(o, c), typeof read(s, c));
`, {}, 'main.js').trimEnd(), 'undefined undefined undefined'));
    it('a key that Symbol gives by a name worked out replaces the iterator', () => assert.strictEqual(runProgram(`
const name = ['itera', 'tor'].join(''), walk = () => { let n = 0; for (const x of [1, 2]) n++; return n; };
const descriptor = { value: function* () { yield 1; }, configurable: true, writable: true }, own = { value: Array.prototype[Symbol['iterator']], configurable: true, writable: true };
const change = key => { Object.defineProperty(Array.prototype, key, descriptor); const n = walk(); Object.defineProperty(Array.prototype, key, own); return n; };
console.log(walk(), change(Reflect.get(Symbol, name)), change(Object.getOwnPropertyDescriptor(Symbol, name).value), walk());
`, {}, 'main.js').trimEnd(), '2 1 1 2'));
    // what the scan leaves out counts on this: the iterator of a class is copied by nothing
    it('nothing copies the iterator of a class onto a built-in', () => assert.strictEqual(runProgram(`
class R { *[Symbol.iterator]() { yield 1; } static *[Symbol.iterator]() { yield 1; } }
const walk = () => { let n = 0; for (const x of [1, 2]) n++; return n; };
const copy = (a, b) => { for (const k of Object.getOwnPropertyNames(b)) if (k !== 'constructor') a[k] = b[k]; for (const k in b) a[k] = b[k]; for (const [k, v] of Object.entries(b)) a[k] = v; };
for (const from of [R.prototype, new R()]) { Object.assign(Array.prototype, from); Object.assign(Array.prototype, { ...from }); copy(Array.prototype, from); }
Object.assign(Array.prototype, R);
console.log(walk(), Object.getOwnPropertyNames(R.prototype).join(), Object.getOwnPropertyNames(new R()).length);
`, {}, 'main.js').trimEnd(), '2 constructor 0'));
    it('a pattern does not read a member whose name is worked out', () => assert.strictEqual(runProgram(`
const k = ['itera', 'tor'].join(''), { [k]: found } = Symbol;
console.log(typeof found);
`, {}, 'main.js').trimEnd(), 'undefined'));
    for (const [what, body] of [
        ['Reflect.defineProperty', 'Reflect.defineProperty({}, "a", { value: 1 });'],
        ['Object.defineProperties', 'Object.defineProperties({}, { a: { value: 1 } });'],
        ['a class that extends Array', 'class X extends Array { *[Symbol.iterator]() { yield 1; } } console.log(new X().length);'],
    ] as const)
        it(`${what} does not compile`, () => assert.throws(() => runProgram(body, {}, 'main.js')));
});
