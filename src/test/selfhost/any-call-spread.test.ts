import { describe, it } from 'node:test';
import { sameAsNode as same } from './same-as-node.js';

describe('a spread in a call of a value held as any', () =>
{
    it('gives a function its elements', () => same(`
    const pair = id(function (x, y) { return x + '-' + y; }), all = id(function (...a) { return a.length + a.join(); });
    console.log(pair(...[1, 2]), pair(...[1]), pair(0, ...[7, 8]), all(...[1, 2]), all('x', ...[1, 2], 'y'), all(...[]));`));

    it('gives a method its elements, and its receiver', () => same(`
    class C { k = 7; m(...a) { return a.length + a.join(); } n(x, y) { return x + y + this.k; } }
    const c = id(new C()), o = id({ k: 7, m(...a) { return a.length + a.join(); }, n(x, y) { return x + y + this.k; } });
    console.log(c.m(1, 2), c.m(...[1, 2]), c.n(...[1, 2]), o.m('p', ...[1, 2]), o.n(...[1, 2]));`));

    it('gives a built-in method its elements', () => same(`
    const a = id([1]);
    console.log(a.push(...[2, 3]), a.join(), a.concat(...[[4], 5]).join(), id('abc').replace(...['b', 'x']));`));
});
