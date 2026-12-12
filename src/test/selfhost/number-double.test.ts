import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function compile(source: string): string
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-'));
    try
    {
        const file = path.join(dir, 'a.tsn');
        const out = path.join(dir, 'a.ll');
        fs.writeFileSync(file, source);
        const r = spawnSync(process.execPath, ['dist/cli.js', file, '-o', out], { cwd: repoRoot, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        return fs.readFileSync(out, 'utf8');
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('number is double', () =>
{
    it('uses the parameter name, not a numbered ssa', () =>
    {
        const ir = compile('export function f(a: i32): i32 { return a; }');
        assert.match(ir, /ret i32 %a\b/);
    });

    it('lowers number params and returns to double, held boxed', () =>
    {
        const ir = compile('export function f(a: number, b: number): number { return a + b; }');
        assert.match(ir, /define i8\* @\w+_f\(i8\* %a\.slot, i8\* %b\.slot\)/);
        assert.match(ir, /%a = bitcast i64 \S+ to double/);
        assert.match(ir, /fadd double/);
    });

    it('uses fsub for `0 - x` and converts a ternary of doubles with `as u32`', () =>
    {
        const ir = compile('export function f(a: number, n: boolean): u32 { return (n ? 0 - a : a) as u32; }');
        assert.match(ir, /fsub double 0\.0, %a/);
        assert.match(ir, /select i1 %\w+, double %\w+, double %a/);
        assert.match(ir, /fptoui double %\w+ to i32/);
    });

    it('calls the NumberRuntime.toString runtime across modules', () =>
    {
        const ir = compile(
            "import { NumberRuntime } from '../src/compiler/plugins/ecmascript-base/number-string.js';\n"
            + "import { puts } from 'std:libc';\n"
            + 'export function main(): i32 { puts("n="); puts(NumberRuntime.toString(1234)); return 0 as i32; }');
        assert.match(ir, /call %class\.ECMAScriptString\* @NumberRuntime\.toString\(double 1234\.0\)/);
    });

    it('desugars (n).toString() to NumberRuntime.toString', () =>
    {
        const ir = compile(
            "import { puts } from 'std:libc';\n"
            + 'export function main(): i32 { const n = 42; puts(n.toString()); return 0 as i32; }');
        assert.match(ir, /call %class\.ECMAScriptString\* @\S*NumberRuntime\.toString\(double/);
    });

    it('x++ yields the old value and a `let` number stays a double global, boxed', () =>
    {
        const ir = compile('let id = 1;\nexport function next(): number { return id++; }');
        // (held as a value: the double is in the constant, and comes back out of every read)
        assert.match(ir, /@id = internal global i8\* inttoptr \(i64 add \(i64 bitcast \(double 1\.0 to i64\)/);
        // (the value read before the store is the one boxed and returned)
        assert.match(ir, /%(\d+) = bitcast i64 %box\.\d+ to double[\s\S]*store i8\* %box\.\d+, i8\*\* @id[\s\S]*fcmp uno double %\1, %\1[\s\S]*ret i8\*/);
    });

    it('lowers a `string` return type to ECMAScriptString', () =>
    {
        const ir = compile('export function f(): string { return "a"; }');
        assert.match(ir, /define %class\.ECMAScriptString\* @\w+_f\(\)/);
    });

    it('parses decimal literals and keeps cast operands typed', () =>
    {
        const ir = compile('export function f(m: number): u32 { return (m * 2 + 0.5) as u32; }');
        assert.match(ir, /fadd double %\d+, 0\.5/);
        assert.match(ir, /fptoui double %\d+ to i32/);
    });
});
