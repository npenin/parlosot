import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** the output of compiling `source` (which must fail) */
function compileFails(source: string): string
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-run-'));
    try
    {
        const file = path.join(dir, 'main.tsn');
        fs.writeFileSync(file, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '-c', path.join(repoRoot, 'compiler.config.json'), '-o', path.join(dir, 'out.ll')], { cwd: dir, encoding: 'utf8' });
        assert.notStrictEqual(build.status, 0, 'compiling should fail');
        return build.stdout + build.stderr;
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('Pointer<T>: a native pointer indexed by the width of T', () =>
{
    it('reads and writes elements at their own width', () =>
    {
        const out = runProgram(`
import { puts, calloc } from 'std:libc';
export function main(): i32
{
    const words = calloc(4 as u32, 4 as u32) as Pointer<i32>;
    words[0] = 258 as i32;
    words[3] = -7 as i32;
    const bytes = words as ptr as Pointer<u8>;
    if (bytes[0] === (2 as u8) && bytes[1] === (1 as u8) && bytes[2] === (0 as u8)) puts('bytes');
    if (words[3] === (-7 as i32)) puts('i32');
    const doubles = calloc(2 as u32, 8 as u32) as Pointer<f64>;
    doubles[1] = 2.5;
    if (doubles[1] === 2.5 && doubles[0] === 0) puts('f64');
    if (words.stride === (4 as u32) && bytes.stride === (1 as u32) && doubles.stride === (8 as u32)) puts('stride');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'bytes\ni32\nf64\nstride');
    });

    it('a Pointer<T> plus an unsigned count is the pointer that many elements further', () =>
    {
        const out = runProgram(`
import { puts, calloc } from 'std:libc';
export function main(): i32
{
    const words = calloc(4 as u32, 4 as u32) as Pointer<i32>;
    words[2] = 30 as i32;
    const later = words + (2 as u32);
    if (later[0] === (30 as i32)) puts('i32');
    later[1] = -4 as i32;
    if (words[3] === (-4 as i32)) puts('shared');
    const bytes = calloc(4 as u32, 1 as u32) as Pointer<u8>;
    bytes[3] = 9 as u8;
    const n = 3 as u8;
    if ((bytes + n)[0] === (9 as u8)) puts('u8 count');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'i32\nshared\nu8 count');
    });

    it('a Pointer<T> is indexed by u8, u16, u32 or number like a native array: a signed integer is a compile error', () =>
    {
        const output = compileFails(`
import { calloc } from 'std:libc';
export function main(): i32
{
    const words = calloc(4 as u32, 4 as u32) as Pointer<i32>;
    const signed = 1 as i32;
    const x = words[signed];
    return 0 as i32;
}
`);
        assert.match(output, /a native array is indexed by u8, u16, u32 or number, not .*i32/);
    });

    it('TypedArray<T> holds a fixed number of raw elements', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const small = new TypedArray<u8>(5 as u32);
    small.fill(200 as u8);
    small[4] = 7 as u8;
    const wide = new TypedArray<i32>(3 as u32);
    wide[2] = -9 as i32;
    if (small.length === (5 as u32) && small[0] === (200 as u8) && small[4] === (7 as u8)) puts('u8');
    if (wide.length === (3 as u32) && wide[2] === (-9 as i32) && wide[0] === (0 as i32)) puts('i32');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'u8\ni32');
    });

    it('TypedArray<T> is indexed and has a length', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function sum(values: TypedArray<u32>): u32
{
    let total = 0 as u32;
    for (let i = 0 as u32; i < values.length; i++)
        total = total + values[i];
    return total;
}
export function main(): i32
{
    const values = new TypedArray<u32>(3 as u32);
    values[0] = 10 as u32;
    values[1] = 20 as u32;
    values[2] = 12 as u32;
    if (sum(values) === (42 as u32)) puts('sum');
    const bytes = new TypedArray<u8>(2 as u32);
    bytes[1] = 255 as u8;
    if (bytes[1] === (255 as u8) && bytes[0] === (0 as u8)) puts('bytes');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'sum\nbytes');
    });

    it('u32[] is a TypedArray<u32>: indexed, with a length, from a typed array', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function sum(values: u32[]): u32
{
    let total = 0 as u32;
    for (let i = 0 as u32; i < values.length; i++)
        total = total + values[i];
    return total;
}
export function main(): i32
{
    const values: u32[] = new TypedArray<u32>(3 as u32);
    values[0] = 10 as u32;
    values[2] = 5 as u32;
    if (sum(values) === (15 as u32)) puts('sum');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'sum');
    });

    it('push on a native array is a compile error that names the growable array', () =>
    {
        const output = compileFails(`
export function main(): i32
{
    const values: u32[] = new TypedArray<u32>(3 as u32);
    values.push(4 as u32);
    return 0 as i32;
}
`);
        assert.match(output, /a native array has a fixed length: 'push' needs a growable array, ECMAScriptArray<.*u32.*>/);
    });

    it('ptr[] is a TypedArray<ptr>: a literal, a new one, indexed; the growable form is ECMAScriptArray<ptr>', () =>
    {
        const out = runProgram(`
import { puts, calloc } from 'std:libc';
export function main(): i32
{
    const p = calloc(1 as u32, 8 as u32);
    const q = calloc(1 as u32, 8 as u32);
    const fixed: ptr[] = [p, q];
    if (fixed.length === (2 as u32) && fixed[0] === p && fixed[1] === q) puts('literal');
    const made: ptr[] = new TypedArray<ptr>(2 as u32);
    made[1] = p;
    if (made[1] === p && made.length === (2 as u32)) puts('new');
    const growing: ECMAScriptArray<ptr> = [];
    growing.push(q);
    growing.push(p);
    let i = 1;
    if (growing[i] === p && growing[0] === q && growing.length === 2) puts('growable');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'literal\nnew\ngrowable');
    });

    it('push on a ptr[] is a compile error that names the growable array', () =>
    {
        const output = compileFails(`
import { calloc } from 'std:libc';
export function main(): i32
{
    const values: ptr[] = [];
    values.push(calloc(1 as u32, 8 as u32));
    return 0 as i32;
}
`);
        assert.match(output, /a native array has a fixed length: 'push' needs a growable array, ECMAScriptArray<.*ptr.*>/);
    });

    it('a literal stored into a native array type is a TypedArray (plain numbers, any width)', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const a: u32[] = [1, 2, 300];
    const b: u8[] = [255, 7];
    const c: u32[] = [];
    if (a.length === (3 as u32) && a[0] === (1 as u32) && a[2] === (300 as u32)) puts('u32');
    if (b[0] === (255 as u8) && b[1] === (7 as u8) && b.length === (2 as u32)) puts('u8');
    if (c.length === (0 as u32)) puts('empty');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'u32\nu8\nempty');
    });

    it('a literal is a TypedArray as an argument, a return value, a field, a property and an assignment', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
function total(values: u32[]): u32
{
    let t = 0 as u32;
    for (let i = 0 as u32; i < values.length; i++)
        t = t + values[i];
    return t;
}
function make(): u32[]
{
    return [4, 5, 6];
}
class Holder
{
    items: u32[];
    constructor()
    {
        this.items = [7, 8];
    }
}
interface Box { data: u8[]; }
export function main(): i32
{
    if (total([1, 2, 3]) === (6 as u32)) puts('arg');
    const m = make();
    if (m.length === (3 as u32) && m[2] === (6 as u32)) puts('return');
    const h = new Holder();
    if (h.items.length === (2 as u32) && h.items[1] === (8 as u32)) puts('field');
    const b: Box = { data: [9, 10] };
    if (b.data.length === (2 as u32) && b.data[1] === (10 as u8)) puts('property');
    let later: u32[] = [1];
    later = [11, 12];
    if (later.length === (2 as u32) && later[1] === (12 as u32)) puts('assign');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'arg\nreturn\nfield\nproperty\nassign');
    });

    it('a native array held as a JSValue is indexed after an explicit cast', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function seen(v: any): any { return v; }
export function main(): i32
{
    const ints: i32[] = [10 as i32, -20 as i32, 30 as i32];
    const bytes: u8[] = [200 as u8, 7 as u8];
    const a = seen(ints);
    const b = seen(bytes);
    if ((a as i32[])[1] === (-20 as i32)) puts('int');
    if ((b as TypedArray<u8>)[0] === (200 as u8)) puts('byte');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'int\nbyte');
    });

    it('is indexed by u8, u16, u32 or number; an unsigned index is not read as signed', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function byte(v: u8): u8 { return v; }
function half(v: u16): u16 { return v; }
export function main(): i32
{
    const big = new TypedArray<u32>(300 as u32);
    const i = byte(250 as u8);
    big[i] = 7 as u32;
    if (big[250 as u32] === (7 as u32)) puts('u8 store');
    if (big[i] === (7 as u32)) puts('u8 load');
    if (big[half(250 as u16)] === (7 as u32)) puts('u16');
    const n: number = 250;
    if (big[n] === (7 as u32)) puts('number');
    if (big[n as u32] === (7 as u32)) puts('cast');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'u8 store\nu8 load\nu16\nnumber\ncast');
    });

    it('any other index is a compile error: a signed integer (cast it to unsigned), a string, a JSValue', () =>
    {
        for (const index of ['signed', 'k', 'seen(1)'])
        {
            const output = compileFails(`
function seen(v: any): any { return v; }
export function main(): i32
{
    const big = new TypedArray<u32>(3 as u32);
    const k: string = "1";
    const signed = 1 as i32;
    const s = big[${index}];
    return 0 as i32;
}
`);
            assert.match(output, /a native array is indexed by u8, u16, u32 or number/);
        }
    });

    it('an index outside the array reads and writes nothing: the program says so and ends', () =>
    {
        const ends = (body: string): string =>
        {
            try
            {
                runProgram(`
import { puts } from 'std:libc';
function index(v: u32): u32 { return v; }
export function main(): i32
{
    const a: u32[] = [1, 2, 3];
    ${body}
    puts('after');
    return 0 as i32;
}
`);
            }
            catch (error)
            {
                return (error as Error).message;
            }
            assert.fail('the program should have ended');
        };
        const read = ends(`if (a[index(2 as u32)] === (3 as u32)) puts('in range'); const x = a[index(5 as u32)];`);
        assert.match(read, /in range\s+TypedArray: index 5 out of range \(length 3\)/);
        assert.doesNotMatch(read, /after/);
        const write = ends(`a[index(3 as u32)] = 9 as u32;`);
        assert.match(write, /TypedArray: index 3 out of range \(length 3\)/);
        assert.doesNotMatch(write, /after/);
        // a negative number is outside too, and the message says which (not its unsigned value)
        const negative = ends(`const n: number = -1; a[n] = 9 as u32;`);
        assert.match(negative, /TypedArray: index -1 out of range \(length 3\)/);
        // a number above 2^31 is a large index, not a negative one
        const large = ends(`const n: number = 3000000000; const x = a[n];`);
        assert.match(large, /TypedArray: index 3000000000 out of range \(length 3\)/);
    });
});
