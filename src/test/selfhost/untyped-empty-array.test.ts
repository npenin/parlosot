/**
 * An array written `[]` in plain JavaScript, where nothing says what it will hold: it is an `any`, as `var xs = []` is.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/untyped-empty-array.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('an untyped [] in JavaScript', () =>
{
    it('holds anything, and has the methods of an array', () =>
        assert.deepStrictEqual(runJavaScript(`
    const xs = []; xs.push(id(1)); xs.push("b"); xs.push(new Set(), [1, 2]); console.log(xs.length, xs[2] instanceof Set, xs[3][1], xs[1]);
    console.log(xs.map(function (x) { return typeof x; }).join(), xs.indexOf("b"), xs.slice(1, 2)[0], xs.concat([3]).length);
    let ys = []; ys.push(3); ys.push(1); ys.sort(); console.log(ys.join(), ys[0] + ys[1]); ys = [5]; console.log(ys[0]);
    const zs = []; for (let i = 0; i < 3; i++) zs[i] = i * 2; console.log(zs.join(), zs.reduce(function (a, b) { return a + b; }, 0));
    const o = { list: [] }; o.list.push(id(1)); console.log(o.list.length); const none = []; console.log(none.join(), none.length, none.pop());
    console.log([...xs, 1].length, Array.isArray(xs));`), [
            '4 true 2 b',
            'number,string,object,object 1 b 5',
            '1,3 4',
            '5',
            '0,2,4 6',
            '1',
            ' 0 undefined',
            '5 true',
        ]));
});
