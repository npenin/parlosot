/**
 * `...x` where `x` is known at run time only: what it iterates over is spread, not only an array.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-spread.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('a value held as any that is spread', () =>
{
    it('gives its elements to an array', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log([...id([1, 2])].join(), [0, ...id(new Set([1, 2])), 3].join(), [...id('ab')].join(), [...id(new Map([[1, 'a']]))][0].join());
    function* two() { yield 5; yield 6; }
    console.log([...id(two())].join());
    report(() => [...id(3)].length);`), ['1,2 0,1,2,3 a,b 1,a', '5,6', 'true number is not iterable']));

    it('gives its elements to a call of a known function', () =>
        assert.deepStrictEqual(runJavaScript(`
    function f(...a) { return a.length + ':' + a.join(); }
    console.log(f(...id([1, 2])), f(...id(new Set([1, 2]))), f(...id('ab')), Math.max(...id(new Set([3, 9, 4]))));`), ['2:1,2 2:1,2 2:a,b 9']));

    it('gives its properties to an object', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log({ a: 0, ...id({ b: 1 }) });`), ['{ a: 0, b: 1 }']));
});
