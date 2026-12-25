/** A local changed inside a `try` keeps its value in `catch`, in `finally` and after, optimized or not. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const skip = !['llc', 'clang'].every(tool => spawnSync(tool, ['--version']).status === 0) && 'needs llc and clang';

/** each function is called once without a `throw` and once with one */
const locals = `import { puts } from 'std:libc';
class Point { x: number; constructor(x: number) { this.x = x; } }
function risky(n: number): number { if (n > 2) { throw new Error("big"); } return n; }
function numberLocal(n: number): number { let x = 1; try { x = 2; risky(n); x = 3; } catch (e) { return x; } return x + 10; }
function booleanLocal(n: number): boolean { let done = false; try { done = true; risky(n); done = false; } catch (e) { return done; } return done; }
function stringLocal(n: number): string { let s = "before"; try { s = "during"; risky(n); s = "after"; } catch (e) { return s; } return s; }
function objectLocal(n: number): number { let p = new Point(1); try { p = new Point(2); risky(n); p = new Point(3); } catch (e) { return p.x; } return p.x; }
function fieldOfLocal(n: number): number { const p = new Point(1); try { p.x = 2; risky(n); p.x = 3; } catch (e) { return p.x; } return p.x; }
function anyLocal(n: number): string { let v: any = 1; try { v = "text"; risky(n); v = 3; } catch (e) { return String(v); } return String(v); }
function parameter(n: number): number { try { n = n + 1; risky(n); n = 0; } catch (e) { return n; } return n; }
function updates(n: number): number { let a = 1; let b = 10; try { a++; b += 5; risky(n); a++; b += 5; } catch (e) { return a * 100 + b; } return a * 100 + b; }
function destructured(n: number): number { let a = 1; let b = 2; try { [a, b] = [7, 8]; risky(n); [a, b] = [3, 4]; } catch (e) { return a * 10 + b; } return a * 10 + b; }
function captured(n: number): number { let x = 1; const add = (): void => { x = x + 1; }; try { add(); x = x + 10; risky(n); add(); } catch (e) { return x; } return x; }
function inFinally(n: number): number { let x = 1; let seen = 0; try { try { x = 5; risky(n); x = 6; } finally { seen = x; } } catch (e) { return seen * 10 + x; } return seen * 100 + x; }
function catchWithFinally(n: number): number
{
    let x = 1; let seen = 0;
    try { try { risky(9); } catch (e) { x = 2; risky(n); x = 3; } finally { seen = x; } } catch (e) { return seen * 10 + x; }
    return seen * 10 + x;
}
function nested(n: number): number
{
    let x = 1;
    try { x = 2; try { x = 3; risky(n); } catch (e) { x = x + 10; risky(n); x = 100; } } catch (e) { return x; }
    return x;
}
function inLoop(): number { let last = 0; for (let i = 0; i < 6; i++) { try { last = last + 1; risky(i); last = last + 10; } catch (e) { } } return last; }
function loopInside(): number { let i = 0; let sum = 0; try { for (i = 0; i < 9; i++) { sum += i; risky(i); } } catch (e) { return i * 100 + sum; } return -1; }
function forOf(): number { let seen = 0; for (const v of [1, 5, 2, 7, 1]) { try { seen = seen * 10 + v; risky(v); } catch (e) { seen = seen + 1000000; } } return seen; }
function retry(): number { let tries = 0; while (true) { try { tries++; if (tries < 4) { throw new Error("again"); } return tries; } catch (e) { continue; } } }
function pendingReturn(n: number): number { let x = 1; try { try { x = 2; return risky(n) + x; } finally { x = x + 40; if (n > 7) { return x; } } } catch (e) { return x; } }
function pendingBreak(): number { let x = 0; for (let i = 0; i < 5; i++) { try { x += 1; if (i === 3) { break; } risky(i + 1); } catch (e) { x += 100; } finally { x += 1000; } } return x; }
function ternary(n: number): number { let x = 1; try { x = n > 0 ? risky(n) + 1 : 5; x = x + 1; risky(9); } catch (e) { return x; } return 0; }
function i32Local(n: i32): i32 { let x = 1 as i32; try { x = 2 as i32; if (n > (2 as i32)) { throw "x"; } x = 3 as i32; } catch (e) { return x; } return x; }
function* counting(n: number): Generator<number> { let x = 1; try { x = 2; yield x; x = 3; risky(n); x = 4; yield x; } catch (e) { yield x + 100; } yield x; }
async function waits(n: number): Promise<number> { let x = 1; try { x = 2; await Promise.resolve(0); x = 3; risky(n); x = 4; } catch (e) { return x; } return x; }
async function noWait(n: number): Promise<number> { let x = 1; try { x = 2; risky(n); x = 4; } catch (e) { return x; } return x; }
export function main(): i32
{
    puts("number " + numberLocal(1) + " " + numberLocal(5));
    puts("boolean " + booleanLocal(1) + " " + booleanLocal(5));
    puts("string " + stringLocal(1) + " " + stringLocal(5));
    puts("object " + objectLocal(1) + " " + objectLocal(5));
    puts("field " + fieldOfLocal(1) + " " + fieldOfLocal(5));
    puts("any " + anyLocal(1) + " " + anyLocal(5));
    puts("parameter " + parameter(1) + " " + parameter(5));
    puts("updates " + updates(1) + " " + updates(5));
    puts("destructured " + destructured(1) + " " + destructured(5));
    puts("captured " + captured(1) + " " + captured(5));
    puts("finally " + inFinally(1) + " " + inFinally(5));
    puts("catch with finally " + catchWithFinally(1) + " " + catchWithFinally(5));
    puts("nested " + nested(1) + " " + nested(5));
    puts("in a loop " + inLoop());
    puts("loop inside " + loopInside());
    puts("for of " + forOf());
    puts("retry " + retry());
    puts("pending return " + pendingReturn(1) + " " + pendingReturn(5) + " " + pendingReturn(9));
    puts("pending break " + pendingBreak());
    puts("ternary " + ternary(1) + " " + ternary(0));
    puts("i32 " + (i32Local(1 as i32) as number) + " " + (i32Local(5 as i32) as number));
    let line = "generator";
    for (const v of counting(1)) { line = line + " " + v; }
    for (const v of counting(5)) { line = line + " " + v; }
    puts(line);
    waits(1).then((v: number): void => { puts("async " + v); });
    waits(5).then((v: number): void => { puts("async throws " + v); });
    noWait(5).then((v: number): void => { puts("async with no wait " + v); });
    return 0 as i32;
}
`;

/** what JavaScript prints */
const localsOutput = `number 13 2
boolean false true
string after during
object 3 2
field 3 2
any 3 text
parameter 0 6
updates 320 215
destructured 34 78
captured 13 12
finally 606 55
catch with finally 33 22
nested 3 13
in a loop 36
loop inside 306
for of 1010015271
retry 4
pending return 3 42 42
pending break 4104
ternary 3 6
i32 3 2
generator 2 4 4 2 103 3
async with no wait 2
async 4
async throws 3
`;

/** hidden locals (counters, iterators, what a `finally` leaves for later) and fields */
const others = `import { puts } from 'std:libc';
class Plain { x: number; y: number; }
function risky(n: number): number { if (n > 2) { throw new Error("big"); } return n; }
function literal(n: number): number { const p = { a: 1 }; try { p.a = 2; risky(n); p.a = 3; } catch (e) { return p.a; } return p.a; }
function element(n: number): number { const list = [1, 1]; try { list[1] = 2; risky(n); list[1] = 3; } catch (e) { return list[1]; } return list[1]; }
function cell(n: number): number { let x = 1; const read = (): number => x; try { x = 2; risky(n); x = 3; } catch (e) { return x; } return read(); }
function noConstructor(n: number): number { const p = new Plain(); p.x = 1; try { p.x = 2; risky(n); p.x = 3; } catch (e) { return p.x; } return p.x; }
function bytes(n: number): number { const b = new Uint8Array(2); b[0] = 1; try { b[0] = 2; risky(n); b[0] = 3; } catch (e) { return b[0]; } return b[0]; }
function switching(n: number): number { let x = 0; for (let i = 0; i < 4; i++) { try { switch (i) { case 0: x += 1; break; case 1: x += 10; risky(n); break; default: x += 100; } x += 1000; } catch (e) { x += 5; } finally { x += 10000; } } return x; }
function deep(n: number): number { let x = 0; try { x = 1; try { x = 2; try { x = 3; risky(n); } finally { x += 10; } } finally { x += 100; } } catch (e) { x += 1000; } finally { x += 10000; } return x; }
function doLoop(): number { let i = 0; do { try { i++; if (i < 5) { continue; } break; } finally { i += 2; } } while (i < 100); return i; }
function forIn(): string { let s = ""; const o = { a: 1, b: 5, c: 2 }; for (const k in o) { try { s = s + k; risky(k === "b" ? 5 : 1); } catch (e) { s = s + "!"; } } return s; }
function mapLoop(): number { const m = new Map<string, number>(); m.set("a", 1); m.set("b", 5); m.set("c", 2); let sum = 0; for (const [k, v] of m) { try { sum += v; risky(v); } catch (e) { sum += 100; } } return sum; }
function* each(): Generator<number> { let x = 0; for (let i = 0; i < 4; i++) { try { x += 1; yield x; risky(i); x += 10; } catch (e) { x += 100; yield x; } finally { x += 1000; } } }
async function steps(): Promise<number> { let x = 0; for (let i = 0; i < 5; i++) { try { x += 1; await Promise.resolve(i); risky(i); x += 10; } catch (e) { x += 100; } finally { x += 1000; } } return x; }
function either(n: number): string { let v: string | undefined = undefined; try { v = "set"; risky(n); v = undefined; } catch (e) { return v ?? "none"; } return v ?? "none"; }
function big(): number { let a = 1; let b = 2; let c = 3; let d = 4; let e1 = 5; let f = 6; let g = 7; let h = 8; for (let i = 0; i < 5; i++) { try { a += i; b += a; c += b; d += c; e1 += d; f += e1; g += f; h += g; risky(i); } catch (e) { h += a + b + c + d + e1 + f + g; } } return h; }
export function main(): i32
{
    puts("literal " + literal(1) + " " + literal(5));
    puts("element " + element(1) + " " + element(5));
    puts("cell " + cell(1) + " " + cell(5));
    puts("no constructor " + noConstructor(1) + " " + noConstructor(5));
    puts("bytes " + bytes(1) + " " + bytes(5));
    puts("switch " + switching(1) + " " + switching(5));
    puts("deep " + deep(1) + " " + deep(5));
    puts("do " + doLoop());
    puts("for in " + forIn());
    puts("map " + mapLoop());
    let line = "generator"; for (const v of each()) { line = line + " " + v; } puts(line);
    puts("either " + either(1) + " " + either(5));
    puts("many " + big());
    steps().then((v: number): void => { puts("async " + v); });
    return 0 as i32;
}
`;

const othersOutput = `literal 3 2
element 3 2
cell 3 2
no constructor 3 2
bytes 3 2
switch 44211 43216
deep 10113 11113
do 9
for in ab!c
map 108
generator 1 1012 2023 3034 3134
either none set
many 5227
async 5235
`;

/**
 * A native object is allocated in the function itself. Its fields are kept only because LLVM does not take our `calloc` (32 bit sizes) for
 * the C one: once it is declared as in C, `--no-gc -O` prints `lost` here, unless objects get the care locals have (jump-safe-slots.ts).
 */
const nativeField = `'use native';
import { puts } from 'std:libc';
class Plain { x: i32; y: i32; constructor(x: i32) { this.x = x; } }
function field(n: i32): i32 { const p = new Plain(1 as i32); try { p.x = 2 as i32; if (n > (2 as i32)) { throw "x"; } p.x = 3 as i32; } catch (e) { return p.x; } return 0 as i32; }
export function main(): i32 { if (field(5 as i32) == (2 as i32)) { puts("kept"); } else { puts("lost"); } return 0 as i32; }
`;

describe('the locals of a function with a try', () =>
{
    for (const [name, source, expected] of [['locals', locals, localsOutput], ['hidden locals and fields', others, othersOutput], ['the fields of a native object', nativeField, 'kept\n']] as const)
        for (const flags of [[], ['-O'], ['-O', '--no-gc']])
            it(`${name} keep their values ${flags.join(' ') || 'without -O'}`, { skip }, () =>
            {
                const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-try-locals-'));
                try
                {
                    fs.writeFileSync(path.join(dir, 'main.tsn'), source);
                    const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.tsn', '--arch', process.arch, ...flags, '-o', 'main', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
                    assert.equal(build.status, 0, build.stdout + build.stderr);
                    // (a loop whose counter goes back never ends)
                    assert.equal(spawnSync(path.join(dir, 'main'), { encoding: 'utf8', timeout: 20000 }).stdout, expected);
                }
                finally
                {
                    fs.rmSync(dir, { recursive: true, force: true });
                }
            });
});
