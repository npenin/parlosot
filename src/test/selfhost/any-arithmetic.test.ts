/**
 * Arithmetic on a value held as `any`: it is a number, whatever the type of the other operand (`2 * x` read `x` as an integer).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-arithmetic.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

/** every operator with a whole number on one side, on each value; `id` hides the type */
const everyOperator = `
    const values = [0.5, -2.5, 7, 4294967297.5, 9007199254740993, NaN, -0, Infinity, '1.5', true, null, undefined];
    const show = v => Object.is(v, -0) ? '-0' : String(v);
    for (const v of values) {
        const x = id(v);
        console.log([3 + -x, 3 - x, 3 * x, 3 / x, 3 % x, 2 ** x].map(show).join(' '));
        console.log([x - 3, x * 3, x / 3, x % 3, x ** 2, -x, +x].map(show).join(' '));
        console.log([x - x, x * x, x / x, x % x].map(show).join(' '));
        console.log([3 & x, 3 | x, 3 ^ x, 3 << x, -9 >> x, -9 >>> x, x & 3, x | 3, x ^ 3, x << 3, x >> 1, x >>> 1, ~x, x | x].map(show).join(' '));
        console.log([3 < x, 3 <= x, 3 > x, 3 >= x, x < 3, x <= 3, x > 3, x >= 3, x < x, x >= x, 3 == x, 3 === x, 3 != x, 7 === x, x === 7].map(show).join(' '));
        let a = id(v), b = id(v), c = id(v), d = id(v), e = id(v);
        a -= 3; b *= 3; c /= 3; d %= 3; e **= 2;
        console.log([a, b, c, d, e].map(show).join(' '));
        let f = id(v), g = id(v), h = id(v), i = id(v), j = id(v), k = id(v);
        f &= 3; g |= 3; h ^= 3; i <<= 3; j >>= 1; k >>>= 1;
        console.log([f, g, h, i, j, k].map(show).join(' '));
        let n = 3, m = 3, o = 3, p = 3, q = 3;
        n -= x; m *= x; o /= x; p %= x; q |= x;
        console.log([n, m, o, p, q].map(show).join(' '));
        let y = id(v), z = id(v);
        console.log([y++, y, ++y, z--, z, --z].map(show).join(' '));
    }
    const big = id(9007199254740992);
    console.log(1 + big, big + 1, 1 - big, 2 * big, big - 1, 3 + id(0.5), id('3') + 1, 1 + id('3'));`;

/** a BigInt of unknown type beside a number: a TypeError, but in a comparison */
const mixedWithBigInt = `
const b = id(3n), m = function (f) { try { console.log(typeof f()); } catch (e) { console.log(e.message); } };
m(function () { return 2 * b; }); m(function () { return b * 2; }); m(function () { return b / 2; }); m(function () { return b % 2; });
m(function () { return b - 1; }); m(function () { return 1 - b; }); m(function () { return b ** 2; }); m(function () { return b & 1; });
m(function () { return 1 | b; }); m(function () { return b ^ 1; }); m(function () { return b << 1; }); m(function () { return b >> 1; });
m(function () { let c = b; c -= 1; return c; }); m(function () { let c = b; c *= 2; return c; });
console.log(2 < b, b < 2, b >= 3, 3 == b, 3 === b, b != 4);
let s = b; s++; console.log(String(s)); --s; console.log(String(s), String(-b));
const o = id({ valueOf: function () { return 7; } }), p = id({ valueOf: function () { return 7n; } });
console.log(o * 2, 1 - o); m(function () { return p * 2; });`;

/** what Node prints for the same program */
function inNode(body: string): string[]
{
    const lines: string[] = [];
    new Function('id', 'console', body)((value: unknown) => value, { log: (...values: unknown[]) => lines.push(values.map(String).join(' ')) });
    return lines;
}

const main = (body: string) => runProgram(`export function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`).trimEnd().split('\n');

describe('arithmetic on a value held as any', () =>
{
    it('gives what Node gives, for every operator', () =>
        assert.deepStrictEqual(runJavaScript(everyOperator), inNode(everyOperator)));

    it('is done on numbers beside a native integer', () =>
        assert.deepStrictEqual(main(`
    const x: any = 0.5, wide: any = 4294967301.5;
    const i = 3 as i32, u = 3 as u8, w = 3 as i64, v = 3 as u32;
    console.log(i * x, i - x, i / x, i % x, i + x, x * i, x - i);
    console.log(u * x, u - x, u / x, u % x, x * u, x - u);
    console.log(w * x, w - x, w / x, w % x, x * w, x - w);
    console.log(v * x, v - x, x - v, i < x, i > x, x < i, u >= x, i == x, x != i);
    console.log(v & wide, wide | v, v ^ wide, u & wide, v << wide, v >>> wide);`),
        ['1.5 2.5 6 0 3.5 1.5 -2.5', '1.5 2.5 6 0 1.5 -2.5', '1.5 2.5 6 0 1.5 -2.5', '1.5 2.5 -2.5 false true true true false true', '1 7 6 1 96 0']));

    it('is cut when the result is stored in a native integer', () =>
        assert.deepStrictEqual(main(`
    const x: any = 2.5;
    const j: i32 = 7 / x, k: u8 = x * 3, m: i64 = 10 - x;
    let i = 7 as i32, a: any = 0.5, n: number = 3;
    i *= x; a -= 3 as i32; n -= x; n *= x;
    console.log(j, k, m, i, a, n);`), ['2 7 7 17 -2.5 1.25']));

    it('steps a property and an element', () =>
        assert.deepStrictEqual(runJavaScript(`
    const o = id({ a: '1', b: 2.5 }), l = id([1.5, 2]);
    console.log(o.a++, o.a, o.b--, o.b, --o.b, ++o.a);
    let i = id(0);
    l[i++]++;
    console.log(l.join(), i);`), ['1 2 2.5 1.5 0.5 3', '2.5,2 1']));

    it('refuses a BigInt beside a number', () =>
        assert.deepStrictEqual(runJavaScript(mixedWithBigInt), inNode(mixedWithBigInt)));
});
