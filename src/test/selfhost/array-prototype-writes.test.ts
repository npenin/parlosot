/**
 * The methods of `Array.prototype` that change their receiver, on a value that is no array: what is missing stays missing, a refused write throws.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/array-prototype-writes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('Array.prototype methods that write', () =>
{
    it('change any value with a length, and that length', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = Array.prototype;
    function show(o) { let s = ""; for (let i = 0; i < 8; i++) if (i in o) s += i + "=" + o[i] + " "; console.log(s + "/" + o.length); }
    const o = id({}); console.log(p.push.call(o, "a", "b"), p.push.call(o)); show(o);
    console.log(p.unshift.call(o, "z"), p.unshift.call(o)); show(o);
    console.log(p.pop.call(o), p.shift.call(o)); show(o); console.log(p.pop.call(o), p.pop.call(o), p.shift.call(o)); show(o);
    const h = id({ length: 5, 0: "a", 3: "d" }); console.log(p.reverse.call(h) === h); show(h); console.log(0 in h, 1 in h, 4 in h);
    console.log(p.shift.call(h)); show(h); console.log(0 in h, 3 in h);
    p.unshift.call(h, 1, 2); console.log(2 in h, 5 in h, h.length);
    const q = id({ length: 6, 0: 5, 2: 1, 3: undefined, 5: 3 }); console.log(p.sort.call(q) === q); show(q); console.log(3 in q, 4 in q, 5 in q);
    console.log(p.sort.call(id({ length: 3, 0: 1, 1: 2, 2: 3 }), function (a, b) { return b - a; })[0]);
    const s = id({ length: 5, 0: 0, 1: 1, 2: 2, 3: 3, 4: 4 }); const t = p.splice.call(s, 1, 2, "x"); console.log(Array.isArray(t), t.join()); show(s);
    console.log(p.splice.call(s, 1, 0, "p", "q").length); show(s); console.log(p.splice.call(s, -2).join(), p.splice.call(s).length); show(s);
    const big = id({ length: 9007199254740991 }); report(function () { return p.push.call(big, 1); }); console.log(p.push.call(big), big.length);
    console.log(p.pop.call(big), big.length); report(function () { return p.unshift.call(big, 1, 2); });
    const frozen = Object.freeze(id({ length: 1, 0: "f" })); report(function () { return p.pop.call(frozen); }); report(function () { return p.push.call(frozen, 1); }); show(frozen);
    const ro = id({ length: 0 }); Object.defineProperty(ro, "length", { value: 0, writable: false }); report(function () { return p.pop.call(ro); });
    report(function () { return p.push.call(undefined, 1); }); report(function () { return p.sort.call(undefined, 5); });
    report(function () { return p.push.call("abc", 1); });
    const g = id({ log: "", get length() { return 1; }, set length(v) { this.log += "L" + v; }, get 0() { return "g"; }, set 0(v) { this.log += "S" + v; } });
    console.log(p.push.call(g, 1), p.reverse.call(g).log, g[1]);
    const c = Object.create({ length: 2, 0: "i", 1: "j" }); console.log(p.reverse.call(c)[0], Object.keys(c).join(), p.pop.call(c), c.length, 1 in c);
    const typed = [3, 1, 2]; console.log(p.sort.call(typed).join(), p.push.call(typed, 9), typed.length, p.splice.call(typed, 0, 1).join(), typed.join());
    const e = id(new Error("e")); console.log(p.push.call(e, "x"), e[0], e.length);`), [
            '2 2',
            '0=a 1=b /2',
            '3 3',
            '0=z 1=a 2=b /3',
            'b z',
            '0=a /1',
            'a undefined undefined',
            '/0',
            'true',
            '1=d 4=a /5',
            'false true true',
            'undefined',
            '0=d 3=a /4',
            'true true',
            'true true 6',
            'true',
            '0=1 1=3 2=5 3=undefined /6',
            'true false false',
            '3',
            'true 1,2',
            '0=0 1=x 2=3 3=4 /4',
            '0',
            '0=0 1=p 2=q 3=x 4=3 5=4 /6',
            '3,4 0',
            '0=0 1=p 2=q 3=x /4',
            'true The length of an array-like cannot be more than 9007199254740991',
            '9007199254740991 9007199254740991',
            'undefined 9007199254740990',
            'true The length of an array-like cannot be more than 9007199254740991',
            'true Cannot delete property \'0\' of #<Object>',
            'true Cannot add property 1, object is not extensible',
            '0=f /1',
            'true Cannot assign to read only property \'length\' of object',
            'true Array.prototype method called on null or undefined',
            'true The comparison function must be either a function or undefined',
            'true Cannot create property \'3\' on string',
            '2 L2 1',
            'j 0,1 i 1 true',
            '1,2,3 4 4 1 2,3,9',
            '1 x 1',
        ]));
});
