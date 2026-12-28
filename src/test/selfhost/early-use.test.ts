import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** how often the IR of `source` asks whether a variable is declared */
function checksIn(source: string, name: string): number
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-early-'));
    try
    {
        const file = path.join(dir, name), out = path.join(dir, 'out.ll');
        fs.writeFileSync(file, source);
        const built = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '-o', out, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        assert.equal(built.status, 0, built.stdout + built.stderr);
        return fs.readFileSync(out, 'utf8').split('call void @EarlyUse.refuse').length - 1;
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('a variable read by a function before its declaration has run', () =>
{
    it('is a ReferenceError in a function, and readable once declared', () =>
    {
        const out = runProgram(`function each(f: () => void): void { f(); }
function value(n: number): string { const a = (): number => c; let r = ''; try { r = String(a()); } catch (e) { r = String(e); } const c = n; return r + ' ' + a(); }
function fn(n: number): string { const a = (): number => b(1); let r = ''; try { r = String(a()); } catch (e) { r = String(e); } const b = (v: number): number => v; return r + ' ' + a(); }
function passed(n: number): string { let r = ''; try { each(() => { r += c; }); } catch (e) { r = 'refused '; } const c = n; each(() => { r += c; }); return r; }
function rounds(n: number): string { let r = ''; for (let i = 0; i < n; i++) { const a = (): number => c; try { r += a(); } catch (e) { r += 'x'; } const c = i; r += a(); } return r; }
export function main(): i32 { console.log(value(3)); console.log(fn(3)); console.log(passed(3)); console.log(rounds(3)); return 0 as i32; }
`);
        assert.match(out, /Cannot access 'c' before initialization 3\n.*Cannot access 'b' before initialization 1\nrefused 3\nx0x1x2/);
    });

    it('is a ReferenceError at the top level of a file, whatever the variable holds', () =>
    {
        const out = runProgram(`const n = () => num, t = () => text + '!', o = () => object.x, l = () => list[1];
function f() { return fn(1); }
const tried = use => { try { return String(use()); } catch (e) { return e instanceof ReferenceError ? 'refused' : 'other'; } };
console.log(tried(n), tried(t), tried(o), tried(l), tried(f));
const num = 5, text = 'x', object = { x: 1 }, list = [1, 2], fn = v => v;
console.log(tried(n), tried(t), tried(o), tried(l), tried(f));
`, {}, 'main.js');
        assert.equal(out.trim(), 'refused refused refused refused refused\n5 x! 1 2 1');
    });

    it('cannot be assigned either', () =>
    {
        const out = runProgram(`function run() { const a = () => { c = 7; }; let r = 'none'; try { a(); } catch (e) { r = 'refused'; } let c = 1; r += c; a(); return r + c; }
const change = () => { top = 7; };
let r = 'none'; try { change(); } catch (e) { r = 'refused'; }
let top = 1;
r += top; change();
console.log(run(), r + top);
`, {}, 'main.js');
        assert.equal(out.trim(), 'refused17 refused17');
    });

    it('is not looked for where nothing that runs before the declaration can read it', () =>
    {
        assert.equal(checksIn(`function show(v) { return name + format(v); }
class Shown { text() { return format(1); } }
const name = 'v' + 1;
const format = v => ':' + v;
console.log(show(1), new Shown().text());
function inside(n) { const a = v => b(v); const b = v => v + c; const c = n * 2; return a(n); }
console.log(inside(2));
`, 'plain.js'), 0);
        assert.notEqual(checksIn(`const read = () => later;
console.log(read());
const later = 1;
`, 'early.js'), 0);
    });
});
