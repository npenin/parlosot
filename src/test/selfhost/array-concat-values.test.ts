/**
 * `concat` with an argument that is no array appends it, whether that is known when compiling or only at run time.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/array-concat-values.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('concat with a value that is no array', () =>
{
    it('appends it in JavaScript, whatever it is', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log([].concat(id(5)).length, [].concat(id({ a: 1 }))[0].a, [1].concat(id([2, 3])).length);
    console.log([1].concat(2).join(), [1].concat([2], 3, "b").join(), [1].concat(["b"])[1], [1].concat().length);
    const xs = [1, 2]; const ys = xs.concat(id("z"), [id(4)]); console.log(ys.join(), xs.length, ys[2] + "!");
    const r = [/a/].concat(id(/b/)); console.log(r.length, typeof r[1]);
    console.log([1].concat({ x: 7 })[1].x, [1].concat(undefined).length, [[1]].concat([[2]], 3).length);
    console.log([1, 2].concat([3]).map(function (x) { return x * 2; }).join());`), [
            '1 1 3',
            '1,2 1,2,3,b b 1',
            '1,2,z,4 2 z!',
            '2 object',
            '7 2 3',
            '2,4,6',
        ]));

    it('appends it in .tsn, where the result keeps its element type', () =>
    {
        const out = runProgram(`
function id(x: any): any { return x; }
function rest(more: string | string[]): string[] { return ["a"].concat(more); }
class Item { constructor(public name: string) { } }
export function main(): i32
{
    const a: number[] = [1];
    const b = a.concat(5, [6]);
    console.log(b.length, b[1] + b[2]);
    console.log(a.concat(id(5)).length, a.concat(id([5, 6]))[2], a.concat(id(7))[1] + 1);
    const s: string[] = ["a"];
    console.log(s.concat("b", ["c"]).join("-"), rest("x").join("-"), rest(["y", "z"]).join("-"));
    const items: Item[] = [new Item("i")];
    console.log(items.concat(new Item("j"))[1].name, items.concat(items).length);
    const any: any[] = [1];
    console.log(any.concat("x", id([2]), id(/r/)).length);
    let calls = 0;
    const next = (): any => { calls++; return calls; };
    console.log(a.concat(next()).length, calls);
    return 0 as i32;
}
`);
        assert.deepStrictEqual(out.trim().split('\n'), ['3 11', '2 6 8', 'a-b-c a-x a-y-z', 'j 2', '4', '2 1']);
    });
});
