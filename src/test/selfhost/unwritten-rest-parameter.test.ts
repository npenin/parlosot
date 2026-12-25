import { describe, it } from 'node:test';
import { sameAsNode as same } from './same-as-node.js';

const f = `function f(...a) { return a.length + ':' + a.map(function (x) { return typeof x + String(x); }).join(); }`;

describe('a rest parameter without a written type, in JavaScript', () =>
{
    it('takes values of different kinds', () => same(`${f}
    console.log(f('x', 1), f(1, 'x', true), f(), f(1), f(1, 2), f('x', undefined, null));
    console.log(f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12));`));

    it('takes spreads among them', () => same(`${f}
    console.log(f('x', ...[1, 2]), f(0, ...[1, 2]), f(1, ...['a']), f(...['a', 'b'], 1), f(...id([1, 'b']), 'c'), f(...'ab', 1));
    function h(p, ...a) { return p + a.join(); }
    console.log(h('k', 'x', ...[1, 2]), h('k'), h(1, 2));`));

    it('does so in an arrow function and in a method', () => same(`
    const arrow = (...a) => a.length + a.join('-');
    console.log(arrow('x', 1), arrow(...[1, 2], 'y'));
    class C { m(...a) { return a.length + a.join(); } static s(...a) { return a.length + a.join(); } }
    console.log(new C().m('c', ...[4]), C.s(1, 'x', ...[2, 3]), C.s(1, 2));
    const o = { m(...a) { return a.length + a.join(); } };
    console.log(o.m('x', 1), o.m(1, ...['y']));`));
});
