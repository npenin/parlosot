/**
 * The methods of an array held as `any`: arguments, positions, callbacks, and a method the program added to `Array.prototype`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-array-methods.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('methods of an array held as any', () =>
{
    it('take the arguments JavaScript gives them', () =>
        assert.deepStrictEqual(runJavaScript(`
    const a = id([1, 2, 3, 2]);
    console.log(a.lastIndexOf(2), a.lastIndexOf(2, 2), a.lastIndexOf(2, -4), a.indexOf(2, 2), a.indexOf(2, -1), a.includes(1, 1), a.at("1"), a.at(-1.7), a.at(NaN));
    console.log(id([NaN]).indexOf(NaN), id([NaN]).includes(NaN), id([NaN]).lastIndexOf(NaN));
    console.log(a.splice(1, 2).join(), a.join(), a.length); console.log(a.splice(1, 0, 7, 8, 9).length, a.join());
    console.log(a.splice(3).join(), a.join(), a.splice().length, a.splice(-1, 5, 6).join(), a.join());
    console.log(a.unshift(0, 5), a.join(), a.unshift(), a.length);
    console.log(id([1, 2]).flatMap(function (x) { return x === 1 ? [x, [x]] : x; }).length);
    console.log(id([3, 1, 2]).sort().join(), id([1, 2, 3]).sort(function (x, y) { return "" + (y - x); }).join());
    report(function () { return id([1]).sort(5); });
    report(function () { return id([1]).map(); });
    report(function () { return id([]).reduce(function () {}); });
    console.log(id([1, 2]).join(undefined), id([1, 2]).some(function (x) { return this.n === x; }, { n: 2 }));
    Array.prototype.last = function () { return this[this.length - 1]; };
    console.log(a.last(), id([4, 5]).last());
    delete Array.prototype.last; report(function () { return id([4]).last === undefined; });
    console.log(Array.prototype.nothing);`), [
            '3 1 -1 3 3 false 2 2 1',
            '-1 true -1',
            '2,3 1,2 2',
            '0 1,7,8,9,2',
            '9,2 1,7,8 0 8 1,7,6',
            '5 0,5,1,7,6 5 5',
            '3',
            '1,2,3 3,2,1',
            'true The comparison function must be either a function or undefined',
            'true undefined is not a function',
            'true Reduce of empty array with no initial value',
            '1,2 true',
            '6 5',
            'true',
            'undefined',
        ]));
});
