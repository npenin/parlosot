import assert from 'node:assert';
import { describe, test } from 'node:test';
import { runProgram } from './run-program.js';

describe('arrays of native elements (i32[])', () =>
{
    test('reach an i32[] parameter with their elements, however they were made', () =>
    {
        const output = runProgram(`
import { printf } from 'std:libc';
function f(v: i32[]): void { printf("%u %d %d\\n", v.length, v[0], v[1]); }
function make(): i32[] { return [5 as i32, 6]; }
export function main(): i32
{
    const a = [3 as i32, 4];
    f(a);
    f(make());
    f(a.map((x: i32): i32 => (x + (1 as i32)) as i32));
    let later: i32[] = [];
    later = a;
    f(later);
    f([...a]);
    f([9 as i32, ...a]);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '2 3 4\n2 5 6\n2 4 5\n2 3 4\n2 3 4\n3 9 3\n');
    });

    test('are what a ...v: i32[] rest parameter reads', () =>
    {
        const output = runProgram(`
function r(...v: i32[]): void { console.log(v); }
function t(head: i32, ...v: i32[]): void { console.log(head as number, v); }
class C { m(...v: i32[]): void { console.log(v); } static s(...v: u8[]): void { console.log(v); } }
export function main(): i32
{
    r(3 as i32, 4 as i32);
    r(3, 4);
    r();
    t(1, 2, 3);
    const b = [7 as i32, 8 as i32];
    r(...b);
    r(1, ...b, 2);
    new C().m(5, 6);
    C.s(200, 1);
    const sum = (...v: i32[]): number => v.reduce((a: number, x: i32) => a + (x as number), 0);
    console.log(sum(1, 2, 3));
    const grown: Array<i32> = [1 as i32];
    grown.push(...b);
    console.log(grown.length, grown[2] as number);
    const o = { m: (...v: i32[]): void => { console.log(v); } };
    o.m(9, 10);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '[ 3, 4 ]\n[ 3, 4 ]\n[]\n1 [ 2, 3 ]\n[ 7, 8 ]\n[ 1, 7, 8, 2 ]\n[ 5, 6 ]\n[ 200, 1 ]\n6\n3 8\n[ 9, 10 ]\n');
    });

    test('have for-of, filter, join, reduce and toString', () =>
    {
        const output = runProgram(`
import { printf } from 'std:libc';
function total(v: i32[]): number { let sum = 0; for (const x of v) sum += x as number; return sum; }
export function main(): i32
{
    const b = [3 as i32, 4, 5];
    for (const x of b)
    {
        b[2] = 9 as i32;
        printf("%d;", x);
    }
    printf("\\n");
    console.log(total(b));
    const kept = b.filter((x: i32) => (x as number) > 3);
    console.log(kept.length as number, kept);
    console.log(b.join("-"), b.join(), \`\${b}\`);
    console.log(b.reduce((a: number, x: i32) => a + (x as number), 0));
    console.log(new Set<i32>([...b]));
    const wide = [(0 - 5) as i64, 7 as i64];
    for (const x of wide)
        printf("%lld;", x);
    printf("\\n");
    return 0 as i32;
}
`);
        assert.strictEqual(output, '3;4;9;\n16\n2 [ 4, 9 ]\n3-4-9 3,4,9 3,4,9\n16\nSet(3) { 3, 4, 9 }\n-5;7;\n');
    });

    test('are printed with their elements, whatever the element type', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const held: any = [(0 - 4) as i32, 3 as i32];
    console.log(held, { list: [1 as i32] });
    console.log([1 as u8, 250 as u8]);
    console.log([0 as i16, (0 - 1) as i16], [65535 as u16]);
    console.log([1.5 as f64, (0 - 2) as f64], [1.5 as f32]);
    console.log([(0 - 5) as i64, 7 as i64], [4000000000 as u32]);
    console.log([[1 as i32], [2 as i32, 3]]);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '[ -4, 3 ] { list: [ 1 ] }\n[ 1, 250 ]\n[ 0, -1 ] [ 65535 ]\n[ 1.5, -2 ] [ 1.5 ]\n[ -5, 7 ] [ 4000000000 ]\n[ [ 1 ], [ 2, 3 ] ]\n');
    });

    test('are text in a string, typed or held by an any', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const b = [3 as i32, 4];
    console.log(\`t:\${b}\`, "c:" + b, String(b), b.toString());
    const held: any = b;
    console.log("any:" + held, \`\${held}\`);
    return 0 as i32;
}
`);
        assert.strictEqual(output, 't:3,4 c:3,4 3,4 3,4\nany:3,4 3,4\n');
    });

    test('are walked from a class field, an optional parameter and a generator', () =>
    {
        const output = runProgram(`
class Held { values: i32[]; constructor(values: i32[]) { this.values = values; } }
function total(v?: i32[]): number { let sum = 0; if (v) for (const x of v) sum += x as number; return sum; }
function* each(v: i32[]): Generator<number> { for (const x of v) yield x as number; }
export function main(): i32
{
    const held = new Held([1 as i32, 2, 3]);
    let sum = 0;
    for (const x of held.values)
    {
        if (x === (2 as i32))
            continue;
        sum += x as number;
    }
    console.log(sum, total(held.values), total());
    for (const x of each(held.values))
        console.log(x);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '4 6 0\n1\n2\n3\n');
    });

    test('are not arrays of the other kind, in either direction', () =>
    {
        assert.throws(() => runProgram(`
function f(v: i32[]): void { console.log(v); }
export function main(): i32
{
    const n: number[] = [1, 2];
    f(n);
    return 0 as i32;
}
`), /Type 'Array<number>' is not assignable to type 'i32\[\]'/);
        assert.throws(() => runProgram(`
function f(v: Array<i32>): void { console.log(v); }
export function main(): i32
{
    const n = [1 as i32];
    f(n);
    return 0 as i32;
}
`), /Type 'i32\[\]' is not assignable to type 'Array<i32>'/);
    });
});
