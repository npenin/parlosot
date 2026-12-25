/**
 * `text += value` where the value is no string: it is converted as `text + value` converts it.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/string-append-values.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('+= on a string with a value of another type', () =>
{
    it('appends the text of a number and of a boolean, in a file that does not name String', () =>
        assert.strictEqual(runProgram(`
export function main(): i32
{
    let s = "1";
    for (const x of [1, 2.5, -3]) { s += x; }
    const yes = true, count = 7 as i32, byte = 200 as u8;
    s += yes; s += !yes; s += count; s += byte; s += s.length > 3;
    console.log(s);
    return 0 as i32;
}
`), '112.5-3truefalse7200true\n'));

    it('appends what may be absent, an object, an array and a bigint', () =>
        assert.strictEqual(runProgram(`
class Point { toString(): string { return "point"; } }
function maybe(given: boolean): number | undefined { return given ? 4 : undefined; }
export function main(): i32
{
    let s = "";
    s += maybe(true); s += maybe(false); s += new Point(); s += [1, 2]; s += 5n;
    console.log(s);
    return 0 as i32;
}
`), '4undefinedpoint1,25\n'));

    it('writes to a field and to an element, evaluates the target once and gives the new text', () =>
        assert.strictEqual(runProgram(`
class Box { text: string = "b"; }
let calls = 0;
function next(): number { calls = calls + 1; return 0; }
export function main(): i32
{
    const box = new Box(), plain = { text: "p" }, texts = ["t"];
    const x = 2, on = false;
    box.text += x; box.text += on; plain.text += x; plain.text += on; texts[next()] += x; texts[next()] += on;
    console.log(box.text, plain.text, texts[0]!, calls);
    let s = "a";
    console.log((s += x) + "!", s.length);
    return 0 as i32;
}
`), 'b2false p2false t2false 2\na2! 2\n'));

    it('works the same in .js', () =>
        assert.deepStrictEqual(runJavaScript(`
    let s = "1"; const x = 2, b = true; s += x; s += b; s += id(3); s += null; s += undefined; console.log(s);
    const o = { t: "o" }, a = ["a"]; o.t += x; a[0] += b; console.log(o.t, a[0]);`), ['12true3nullundefined', 'o2 atrue']));
});
