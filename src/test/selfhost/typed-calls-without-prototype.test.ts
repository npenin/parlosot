/**
 * A program that cannot reach the prototype of a built-in pays nothing for the methods other programs replace: its typed calls have no test.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/typed-calls-without-prototype.test.js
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

/** whether the code of a program with `body`, in its main function or, for a `.js` file, in its module, tests its calls */
function isTested(body: string, name = 'main.ts'): boolean
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-untested-'));
    try
    {
        const file = path.join(dir, name);
        fs.writeFileSync(file, name.endsWith('.js') ? `const xs = [1, 2]; ${body}\nconsole.log(xs.slice(1).length);\n` : `export function main(): i32\n{\n    const xs = [1, 2]; ${body}\n    console.log(xs.slice(1).length);\n    return 0 as i32;\n}\n`);
        const build = spawnSync(process.execPath, [path.join(root, 'dist/cli.js'), file, '-c', path.join(root, 'compiler.config.json'), '-o', path.join(dir, 'main.ll')], { cwd: dir, encoding: 'utf8' });
        assert.strictEqual(build.status, 0, build.stdout + build.stderr);
        return fs.readFileSync(path.join(dir, 'main.ll'), 'utf8').includes('builtinMethodsChanged');
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('typed calls of a program that reaches no built-in prototype', () =>
{
    it('are not tested', () => assert.strictEqual(isTested('const o = { a: 1 }; const copy = Object.create(Object.getPrototypeOf(o)); console.log(copy === o);'), false));
    const walk = 'let p: object = xs; while (p) { console.log(Object.getOwnPropertyNames(p).length); p = Object.getPrototypeOf(p); }';
    const untested: [string, string][] = [
        ['a walk up the chain that reads names', walk],
        ['a prototype only used as a condition', 'const p = Object.getPrototypeOf(xs as any); if (p) console.log(1);'],
        ['a member of that name read from something else', 'const names = { getPrototypeOf: "f" }; console.log(names.getPrototypeOf);'],
    ];
    for (const [what, body] of untested)
        it(`are not tested: ${what}`, () => assert.strictEqual(isTested(body), false));
    const tested: [string, string][] = [
        ['written in a member', `const o: any = {}; ${walk.replace('while', 'o.kept = p; while')}`],
        ['written to', walk.replace('p = Object', '(p as any).slice = 1; p = Object')],
        ['returned', 'const f = (): any => { const p = Object.getPrototypeOf(xs as any); return p; }; console.log(typeof f());'],
        ['captured', 'const p: any = Object.getPrototypeOf(xs as any); const f = (): any => p; console.log(typeof f());'],
        ['passed on', 'const f = (q: any): string => typeof q; const p = Object.getPrototypeOf(xs as any); console.log(f(p));'],
        ['given to another variable', walk.replace('p = Object', 'const q = p; console.log(typeof q); p = Object')],
        ['assigned to a second variable in one expression', 'let p: any; let q: any; q = p = Object.getPrototypeOf(xs as any); console.log(typeof q);'],
        ['stored in an array', 'const p = Object.getPrototypeOf(xs as any); const all: any[] = [p]; console.log(all.length);'],
        ['held by a variable of the same name as another', `${walk} { const p: any = Object.getPrototypeOf(xs as any); console.log(typeof p); }`],
        ['given to a function that hides the built-in', 'const f = (Object: any): void => { const p = Object.getPrototypeOf(1); if (p) console.log(1); }; console.log(typeof f);'],
    ];
    for (const [what, body] of tested)
        it(`are tested once a prototype is ${what}`, () => assert.strictEqual(isTested(body), true));
    const testedModules: [string, string][] = [
        ['is read as a value', 'const g = Object.getPrototypeOf; console.log(typeof g);'],
        ['is called through an alias of Object', 'const O = Object; const p = O.getPrototypeOf({}); console.log(typeof p);'],
        ['gives a variable of the module', 'let p = Object.getPrototypeOf(xs); if (p) console.log(1);'],
        ['is called by its name as a string', 'const f = () => { const p = Object["getPrototypeOf"](xs); return p; }; console.log(typeof f());'],
    ];
    for (const [what, body] of testedModules)
        it(`are tested once getPrototypeOf ${what}`, () => assert.strictEqual(isTested(body, 'main.js'), true));
    // (it cannot lead to the prototype of a built-in: were that to change, reading the name would have to count)
    it('getPrototypeOf called through another name refuses a built-in value', () => assert.throws(() => runProgram(`
const { getPrototypeOf } = Object; const p = getPrototypeOf([1]); console.log(typeof p);
`, {}, 'main.js')));
    it('are tested once a prototype is named', () => assert.strictEqual(isTested('const p = Array.prototype as any; console.log(typeof p);'), true));
    it('are tested once the prototype of a value is asked for', () => assert.strictEqual(isTested('const p = Object.getPrototypeOf(xs as any); console.log(typeof p);'), true));
    it('see a method replaced through Object.getPrototypeOf', () => assert.strictEqual(runProgram(`
const xs = [1, 2]; Object.getPrototypeOf(xs).indexOf = () => "p"; console.log(xs.indexOf(2));
`, {}, 'main.js').trimEnd(), 'p'));
});
