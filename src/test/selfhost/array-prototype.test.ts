/**
 * `Array.prototype` as an object of the program: its methods are values, and those that only read take any receiver.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/array-prototype.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('Array.prototype', () =>
{
    it('is one object, with its methods and its constructor', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = Array.prototype;
    console.log(typeof p, p === Array.prototype, p.constructor === Array, p.length);
    console.log(p.map.name, p.map.length, p.slice.length, p.concat.length, p.push.length, Object.keys(p).length);
    const d = Object.getOwnPropertyDescriptor(p, "map"); console.log(d.writable, d.enumerable, d.configurable);
    const l = Object.getOwnPropertyDescriptor(p, "length"); console.log(l.writable, l.enumerable, l.configurable);
    console.log(Object.getPrototypeOf([1]) === p, Object.getPrototypeOf(p) === Object.prototype);
    console.log(p.isPrototypeOf([1]), p.isPrototypeOf({}), Object.prototype.isPrototypeOf([]));
    console.log(p[Symbol.iterator] === p.values);
    console.log("map" in p, p.hasOwnProperty("push"));
    console.log(p.join.call([1, 2, 3], "-"), p.map.call([1, 2], function (x) { return x * 2; }).join());
    const join = Function.prototype.call.bind(Array.prototype.join); console.log(join(["a", "b"], "+"));
    const push = Function.prototype.call.bind(Array.prototype.push); const a = [1]; console.log(push(a, 2, 3), a.join());`), [
            'object true true 0',
            'map 1 2 1 1 0',
            'true false true',
            'true false false',
            'true true',
            'true false true',
            'true',
            'true true',
            '1-2-3 2,4',
            'a+b',
            '3 1,2,3',
        ]));

    it('runs the methods that read on any value with a length', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = Array.prototype;
    const o = { length: 4, 0: "a", 1: "b", 3: "d" };
    const seen = []; p.forEach.call(o, function (x, i, all) { seen.push(x + i + (all === o)); }); console.log(seen.length, seen[0], seen[2]);
    const m = p.map.call(o, function (x) { return x + "!"; }); console.log(m.length, m[0], m[2], m[3], Array.isArray(m));
    console.log(p.filter.call(o, function (x) { return x !== "a"; }).join());
    console.log(p.some.call(o, function (x) { return x === "d"; }), p.every.call(o, function (x) { return typeof x === "string"; }));
    let calls = 0; console.log(p.find.call(o, function (x) { calls++; return x === undefined; }), calls, p.findIndex.call(o, function (x) { return x === "d"; }));
    console.log(p.reduce.call(o, function (s, x) { return s + x; }), p.reduce.call(o, function (s, x) { return s + x; }, "-"));
    console.log(p.indexOf.call(o, "d"), p.indexOf.call(o, undefined), p.includes.call(o, undefined), p.lastIndexOf.call(o, "b"), p.lastIndexOf.call(o, "d", -2), p.indexOf.call(o, "a", 1));
    console.log(p.join.call(o), p.join.call(o, ""), p.slice.call(o, 1, 4).length, p.slice.call(o, -1)[0], p.at.call(o, -1));
    console.log(p.flatMap.call(o, function (x) { return [x, x]; }).join());
    console.log(p.concat.call(o, [1], 2).length, p.concat.call([1], [2, [3]], 4).length);
    const s = id({ length: 2, 0: "x", 1: "y" }); s[Symbol.isConcatSpreadable] = true; console.log(p.concat.call([0], s).join());
    const n = id([1, 2]); n[Symbol.isConcatSpreadable] = false; console.log(p.concat.call([0], n).length);
    console.log(p.join.call("abc", "-"), p.map.call("abc", function (c) { return c + c; }).join(), p.indexOf.call("abc", "c"));
    console.log(p.toString.call({ join: function () { return "J"; } }), p.toString.call({}), p.toString.call([1, [2, 3]]));
    function f(a, b) {}
    console.log(p.join.call(5), p.map.call(true, function () { return 1; }).length);
    report(function () { return p.forEach.call(undefined, function () {}); });
    report(function () { return p.map.call(o, 5); });
    report(function () { return p.reduce.call({ length: 0 }, function () {}); });
    report(function () { return p.forEach.call([1], undefined); });
    const big = id({ length: 9007199254740995 }); big[9007199254740990] = "last"; console.log(p.indexOf.call(big, "last", -2), p.lastIndexOf.call(big, "last"), p.at.call(big, -1), p.includes.call(big, "last", -1));
    const g = { get length() { return "3"; }, get 1() { return "one"; } }; console.log(p.join.call(g, "|"));
    const child = Object.create({ 0: "inherited", length: 1 }); console.log(p.join.call(child), p.indexOf.call(child, "inherited"));
    const that = { k: 7 }; console.log(p.map.call(o, function () { return this.k; }, that).join(), p.map.call([1, 2], function () { return this.k; }, that).join());`), [
            '3 a0true d3true',
            '4 a! undefined d! true',
            'b,d',
            'true true',
            'undefined 3 3',
            'abd -abd',
            '3 -1 true 1 -1 -1',
            'a,b,,d abd 3 d d',
            'a,a,b,b,d,d',
            '3 4',
            '0,x,y',
            '2',
            'a-b-c aa,bb,cc 2',
            'J [object Object] 1,2,3',
            ' 0',
            'true Array.prototype method called on null or undefined',
            'true 5 is not a function',
            'true Reduce of empty array with no initial value',
            'true undefined is not a function',
            '9007199254740990 9007199254740990 last true',
            '|one|',
            'inherited 0',
            '7,7,,7 7,7',
        ]));

    it('works on a typed array', () =>
        assert.deepStrictEqual(runJavaScript(`
    const t = id(new Uint8Array([3, 1, 2])), p = Array.prototype;
    console.log(p.join.call(t, "-"), p.indexOf.call(t, 2), p.map.call(t, function (x) { return x * 200; }).join());`), ['3-1-2 2 600,200,400']));

    it('refuses by name what the runtime does not have', () =>
        assert.deepStrictEqual(runJavaScript(`
    report(function () { return Array.prototype.fill; });
    console.log("fill" in Array.prototype, Array.prototype.nothing);`), [
            "false Reading the method 'fill' of a built-in as a value is not supported yet",
            'false undefined',
        ]));
});
