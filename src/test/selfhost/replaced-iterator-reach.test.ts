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
        ['names next and asks for a prototype', 'const p = Object.getPrototypeOf([1].values()); p.next = () => ({ done: true });'],
        ['may write next by an index', 'const p = Object.getPrototypeOf([1].values()), k = "ne" + "xt"; p[k] = () => ({ done: true });'],
    ];
    for (const [what, body] of asked)
        it(`ask when it ${what}`, () => assert.strictEqual(isAsked(body), true));
    it('ask when two modules only can together', () => assert.strictEqual(isAsked('import { read } from "./read.js"; import { S } from "./symbol.js"; console.log(typeof read(S, "itera" + "tor"));',
        { 'read.js': 'export const read = (o, k) => o[k];', 'symbol.js': 'export const S = Symbol;' }), true));
    // (were one of these to give something, the scan would have to count it)
    it('a name worked out when the program runs leads to no built-in', () => assert.strictEqual(runProgram(`
const c = ['constr', 'uctor'].join('');
const o = {}, s = Symbol('a'), read = (v, k) => v[k];
console.log(typeof o[c], typeof read(o, c), typeof read(s, c));
`, {}, 'main.js').trimEnd(), 'undefined undefined undefined'));
});
