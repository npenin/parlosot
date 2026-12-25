import assert from 'node:assert';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import { runJavaScript } from './run-javascript.js';

/** the lines Node prints for the same code */
function inNode(body: string): string[]
{
    const lines: string[] = [];
    vm.runInNewContext(`function id(x) { return x; } ${body}`, { console: { log: (...values: unknown[]) => lines.push(values.join(' ')) } });
    return lines;
}
const same = (body: string): void => assert.deepStrictEqual(runJavaScript(body), inNode(body));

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
