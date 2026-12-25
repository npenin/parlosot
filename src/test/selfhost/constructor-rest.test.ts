import { describe, it } from 'node:test';
import { sameAsNode as same } from './same-as-node.js';

const c = `class C { a = id(0); p = id(0); constructor(p, ...a) { this.p = p; this.a = a; } n() { return this.p + ':' + this.a.length + String(this.a.join()); } }`;

describe('a constructor with a rest parameter without a written type, in JavaScript', () =>
{
    it('takes any number of values, and spreads', () => same(`${c}
    class R { a = id(0); constructor(...a) { this.a = a; } n() { return this.a.length + String(this.a.join()); } }
    console.log(new R(1, 'b').n(), new R().n(), new R(1, 2).n(), new R(...[1, 2], 'q').n(), new R(...new Set([3])).n());
    console.log(new C(1, 'b').n(), new C(1).n(), new C().n(), new C('x', ...[1, 2]).n());`));

    it('does so when the class is held as any', () => same(`${c}
    const D = id(C);
    console.log(new D(1, 'b').n(), new D('x', ...[1, 2]).n(), new D(...[7, 8, 9]).n());`));

    it('does so for super() and in a subclass without a constructor', () => same(`${c}
    class D extends C {}
    class E extends C { constructor(x, y) { super(x, y, 3); } }
    class F extends C { constructor(...b) { super('f', ...b, 'z'); } }
    console.log(new D(1, 'b').n(), new E('p', 2).n(), new F('p', 2).n());`));

    it('does so for a class that captures', () => same(`
    function make(z)
    {
        class C { t = id(0); constructor(p, ...a) { this.t = p + a.length + z; } }
        class D extends C { constructor(...q) { super('d', ...q); } }
        return [new C('c', 1, 'b').t, new D(1, 'b').t, new C(...[1, 2, 3]).t];
    }
    console.log(make('!').join());`));
});
