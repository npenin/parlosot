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

/** whether the code of a program with `body` tests its calls */
function isTested(body: string): boolean
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-untested-'));
    try
    {
        const file = path.join(dir, 'main.ts');
        fs.writeFileSync(file, `export function main(): i32\n{\n    const xs = [1, 2]; ${body}\n    console.log(xs.slice(1).length);\n    return 0 as i32;\n}\n`);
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
    it('are tested once a prototype is named', () => assert.strictEqual(isTested('const p = Array.prototype as any; console.log(typeof p);'), true));
    it('are tested once the prototype of a value is asked for', () => assert.strictEqual(isTested('const p = Object.getPrototypeOf(xs as any); console.log(typeof p);'), true));
    it('see a method replaced through Object.getPrototypeOf', () => assert.strictEqual(runProgram(`
const xs = [1, 2]; Object.getPrototypeOf(xs).indexOf = () => "p"; console.log(xs.indexOf(2));
`, {}, 'main.js').trimEnd(), 'p'));
});
