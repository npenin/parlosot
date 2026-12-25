import { describe, it } from 'node:test';
import { sameAsNode as same } from './same-as-node.js';

describe('a spread that reaches parameters that are no rest, in JavaScript', () =>
{
    it('gives a function the values, undefined past the end, and its defaults', () => same(`
    function k(x, y) { return x + '-' + y; }
    function d(x, y = 5, ...z) { return x + '-' + y + '-' + z.length + z.join(); }
    const xs = [1, 2], one = ['a'], many = [1, 'b', 3, 4];
    console.log(k(...xs), k(0, ...xs), k(...one), k(...many), k(...[]), k(...id(xs)), k(...new Set([8, 9])));
    console.log(d(...one), d(...xs), d(...many), d('p', ...many), d(...xs, ...many), d(...[], 'q'));`));

    it('does so for a constructor, super(), a method and a static method', () => same(`
    class C { s = id(0); constructor(x, y = 'd') { this.s = x + '-' + y; } m(x, y = 5) { return x + '-' + y + '/' + this.s; } static t(x, y) { return x + '+' + y; } }
    class D extends C { constructor(...a) { super(...a); } }
    class E extends C { constructor(a, b) { super(...[a, b]); } }
    console.log(new C(...[1, 2]).s, new C(...[1]).s, new C('q', ...[3, 4]).s, new C(...[1, 2]).m(...[7]), C.t(...[1, 2]));
    console.log(new D(1, 2).s, new E(3, 4).s, new D(1).s);
    const o = { k: function (x, y) { return x + '-' + y; } };
    console.log(o.k(...[1, 2]), o.k(0, ...['z']));`));

    it('evaluates the receiver and each argument once, in order', () => same(`
    const log = id([]); const t = (n) => { log.push(n); return n; };
    class C { m(x, y) { return x + y; } }
    const mk = () => { log.push('recv'); return new C(); };
    console.log(mk().m(t(1), ...[t(2)]), log.join());
    function k(x, y) { return [x, y]; }
    k(...[t(5), t(6)]);
    console.log(log.join(), k(...[1, 2]).length, k(...[1, 2])[1], k(...k(3, 4)).join('/'));
    const f = (a, b) => a * 10 + b; console.log(f(...[4, 2]), f(...[4, 2]) + 1, \`\${f(...[1, 1])}\`);`));
});
