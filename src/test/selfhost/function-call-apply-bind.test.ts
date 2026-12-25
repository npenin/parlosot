import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';
import { sameAsNode as same } from './same-as-node.js';

describe('call, apply and bind of a function of the same file, in JavaScript', () =>
{
    it('apply takes a list', () => same(`
    function f(...a) { return a.join(); } function k(x, y) { return x + '-' + y; } function th(x) { return this.v + x; } const o = { v: 1 }; const xs = [1, 2];
    console.log(f.apply(null, [1, 'x']), k.apply(null, xs), k.apply(undefined, [1]), k.apply(null), th.apply(o, [2]));`));

    it('call hands over this', () => same(`
    function f(...a) { return a.join(); } function k(x, y) { return x + '-' + y; } function th(x) { return this.v + x; } const o = { v: 1 }; const xs = [1, 2];
    console.log(f.call(null, 1, 'x'), k.call(null, 1, 2), k.call(null, ...xs), th.call(o, 2), k.call(id(o), 1, 2), (() => 3).call(null));`));

    it('bind keeps this and the first arguments', () => same(`
    function f(...a) { return a.join(); } function k(x, y) { return x + '-' + y; } function th(x) { return this.v + x; } const o = { v: 1 }; const xs = [1, 2];
    console.log(k.bind(null, 1)(2), f.bind(null, 1)(2, 3), k.bind(null, ...xs)(), th.bind(o)(2));`));

    it('they work on a function an object holds and on built-ins', () => same(`
    const g = (x, y) => x * y; const o = { m(a) { return this.v + a; }, v: 2 }; console.log(g.apply(null, [3, 4]), o.m.apply(o, [1]), o.m.call({ v: 5 }, 1), o.m.bind({ v: 6 })(1), Math.max.apply(null, [1, 5, 2]), Array.prototype.slice.call([1, 2, 3], 1).join());`));

    it('a function that reads this gets it, whatever name holds it', () => same(`
    const o = { v: 1 };
    function f(x) { return x + 1; }
    let g = f; g = t; const h = f;
    function t(x) { return this.v + x; }
    function a(x) { return (() => this.v + x)(); }
    function d(x = this.v) { return x; }
    console.log(f.call(o, 1), g.call(o, 1), h.call(o, 1), t.call(o, 1), a.call(o, 1), f.call(id(o), 1));`));

    it('so does one declared after the call, at the top of the file', () => assert.strictEqual(runProgram(`
import { run } from './lib.js';
export function main(): i32 { run(); return 0 as i32; }
`, { 'lib.js': `const o = { v: 1 };
export function run() { console.log(f.call(o, 1), t.call(o, 1), a.call(o, 1)); }
function t(x) { return this.v + x; }
function a(x) { return (() => this.v + x + 5)(); }
function f(x) { return x + 1; }
` }).trimEnd(), '2 2 7'));
});
