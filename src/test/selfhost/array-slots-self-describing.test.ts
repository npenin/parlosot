import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('the slots of an array say what they hold', () =>
{
    // (a growable array of native integers is `ECMAScriptArray<i32>`: `i32[]` is a fixed length `TypedECMAScriptArray<i32>`)
    it('reads integers, booleans, strings and nested arrays of a typed array seen as any', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function seen(v: any): any { return v; }
export function main(): i32
{
    const ints: ECMAScriptArray<i32> = [10 as i32, -20 as i32, 30 as i32];
    const bytes: ECMAScriptArray<u8> = [200 as u8, 7 as u8];
    const flags: boolean[] = [true, false];
    const words: string[] = ["a", "b"];
    const grid: number[][] = [[1, 2], [3, 4]];
    const a = seen(ints);
    const b = seen(bytes);
    const f = seen(flags);
    const w = seen(words);
    const g = seen(grid);
    if ((a[1] as number) === -20) puts('int');
    if ((b[0] as number) === 200) puts('byte');
    if (f[0] === true && f[1] === false) puts('flags');
    puts(w[1] as string);
    const row = g[1];
    if ((row[0] as number) === 3) puts('grid');
    // typed reads of the same arrays
    if (ints[2] === (30 as i32) && bytes[0] === (200 as u8)) puts('typed');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'int\nbyte\nflags\nb\ngrid\ntyped');
    });

    it('a growable array of native integers is read, written and pushed with its element type', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
    const ints: ECMAScriptArray<i32> = [10 as i32];
    ints.push(-20 as i32);
    ints.push(30 as i32);
    ints[0] = 11 as i32;
    let sum = 0 as i32;
    for (let i = 0; i < ints.length; i++)
        sum = sum + ints[i];
    const second: i32 = ints[1];
    if (sum === (21 as i32) && second === (-20 as i32)) puts('ecmascript');
    const bytes: Array<u8> = [200 as u8];
    bytes.push(7 as u8);
    const first: u8 = bytes[0];
    if (first === (200 as u8) && bytes[1] === (7 as u8) && bytes.length === 2) puts('array');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'ecmascript\narray');
    });

    it('reads a string array filled by push, splice, concat and map, seen as any', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function seen(v: any): any { return v; }
export function main(): i32
{
    const words: string[] = [];
    words.push("x");
    words.push("y" + "z");
    const more = words.concat(["w"]);
    const upper = more.map(s => s + "!");
    const w = seen(upper);
    puts(w[0] as string);
    puts(w[1] as string);
    puts(w[2] as string);
    const joined = (seen(more) as string[]).join(",");
    puts(joined);
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'x!\nyz!\nw!\nx,yz,w');
    });

    // the union parser of the self-hosted compiler builds `members: [left, right]` this way: stamped as opaque pointers, its objects read through
    // a JSValue were wrapped as native ones and had no properties (`x!` on a union was not narrowed natively)
    it('reads the plain objects of a literal of a union type seen as any', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
interface Prim { kind: 'primitive'; name: string }
interface Ref { kind: 'typeRef'; name: string }
interface Uni { kind: 'union'; members: Ty[] }
type Ty = Prim | Ref | Uni;
function isTy(value: unknown): value is Ty { return typeof value === 'object' && value !== null && 'kind' in value; }
function join<T>(left: T, right: T): T
{
    if (!isTy(left) || !isTy(right))
        throw new Error('not types');
    return { kind: 'union', members: [left, right] } as T;
}
export function main(): i32
{
    const a: Ty = { kind: 'typeRef', name: 'T' };
    const b: Ty = { kind: 'primitive', name: 'never' };
    const seen: any = join<Ty>(a, b);
    puts(String(seen.members[0].kind));
    puts(String(seen.members[1].name));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'typeRef\nnever');
    });
});
