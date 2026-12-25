/**
 * An array literal of values of different types: each element is read back as what it is, a native object (`RegExp`, `Map`) included.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/mixed-array-values.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const lines = (output: string): string[] => output.trim().split('\n');

describe('a mixed array literal in .js', () =>
{
    const javascript = (body: string) => lines(runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `
function kind(x) {
    if (x === Math) return "Math";
    if (x instanceof RegExp) return "RegExp " + x.source;
    if (x instanceof Map) return "Map " + x.size;
    if (x instanceof Set) return "Set " + x.size;
    return typeof x + " " + String(x);
}
function all(xs) { let text = ""; for (let i = 0; i < xs.length; i++) text += kind(xs[i]) + ", "; return text; }
export function run() {
${body}
}
` }));

    it('keeps a built-in and a native object next to a number or a string', () =>
        assert.deepStrictEqual(javascript(`
    console.log(kind([1, Math][1]), [/a/, 1][0] instanceof RegExp);
    const a = [1, Math, /b/, new Map([[1, 2]]), new Set([1, 2, 3]), Symbol("s"), "t", true, null];
    console.log(kind(a[0]), kind(a[1]), kind(a[2]), kind(a[3]), kind(a[4]), kind(a[5]), kind(a[6]), kind(a[7]), a[8]);
    const b = ["s", new Map()];
    console.log(kind(b[1]), typeof [Symbol("q"), "s"][0]);`), [
            'Math true',
            'number 1 Math RegExp b Map 1 Set 3 symbol Symbol(s) string t boolean true null',
            'Map 0 symbol',
        ]));

    it('passes, iterates and spreads them', () =>
        assert.deepStrictEqual(javascript(`
    const a = [1, Math, /b/, new Set([1])];
    console.log(all(a));
    console.log(all([...a, "end", new Map()]));
    const same = [/x/, /y/];
    console.log(all([0, ...same]), all(same));
    let text = "";
    for (const x of a) text += kind(x) + ";";
    a.forEach(function (x) { text += kind(x) + "."; });
    console.log(text);
    a.push(new Map());
    console.log(kind(a[4]), a.indexOf(Math), a.length);`), [
            'number 1, Math, RegExp b, Set 1, ',
            'number 1, Math, RegExp b, Set 1, string end, Map 0, ',
            'number 0, RegExp x, RegExp y,  RegExp x, RegExp y, ',
            'number 1;Math;RegExp b;Set 1;number 1.Math.RegExp b.Set 1.',
            'Map 0 1 5',
        ]));
});

describe('a mixed array literal in .tsn', () =>
{
    it('keeps a native object, read by index, iterated, spread and passed on', () =>
        assert.deepStrictEqual(lines(runProgram(`
function kind(x: any): string
{
    if (x instanceof RegExp) return "RegExp";
    if (x instanceof Map) return "Map";
    if (x instanceof Set) return "Set";
    return typeof x;
}
function all(xs: any): string { let text = ""; for (let i = 0; i < xs.length; i++) text += kind(xs[i]) + " "; return text; }
export function main(): i32
{
    const a = [1, /a/, new Map<string, number>(), Symbol("s"), "t"];
    console.log(kind(a[0]), kind(a[1]), kind(a[2]), kind(a[3]), kind(a[4]));
    console.log(all(a));
    console.log(all([...a, new Set<number>()]));
    const same = [/x/, /y/];
    console.log(all([0, ...same]));
    let text = "";
    for (const x of a) text += kind(x) + ";";
    console.log(text);
    const first = [/abc/, "s"][0];
    if (first instanceof RegExp) console.log(first.test("xabc"));
    const held: (string | RegExp)[] = ["s", /q/];
    held.push(/r/);
    const last = held[2];
    if (last instanceof RegExp) console.log(last.source, held.length);
    return 0 as i32;
}
`)), [
            'number RegExp Map symbol string',
            'number RegExp Map symbol string ',
            'number RegExp Map symbol string Set ',
            'number RegExp RegExp ',
            'number;RegExp;Map;symbol;string;',
            'true',
            'r 3',
        ]));
});
