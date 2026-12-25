import { describe, it } from 'node:test';
import { sameAsNode as same } from './same-as-node.js';

describe('a built-in method the program replaces or deletes, called through any', () =>
{
    it('sees each way to write it', () => same(`
    const a = id([3, 1, 2]);
    Object.defineProperty(Array.prototype, 'at', { value: function (i) { return 'at' + i + this.length; }, writable: true, configurable: true });
    const key = id('indexOf'); Array.prototype[key] = function () { return 'key'; };
    Object.assign(Array.prototype, { includes: function () { return 'assigned'; } });
    const proto = id(Array.prototype); proto.slice = function () { return 'alias'; };
    console.log(a.at(1), a.indexOf(3), a.includes(3), a.slice(1), a.concat([4]).length, a.map((x) => x * 2).join('/'));
    Object.defineProperty(Array.prototype, 'some', { get: function () { return function () { return 'got'; }; }, configurable: true });
    console.log(a.some(), typeof a.some);
    const join = Array.prototype.join; Array.prototype.join = () => 'J'; console.log(a.join('-')); Array.prototype.join = join; console.log(a.join('-'));`));

    it('sees a deleted one, one that is no function any more, and an added one', () => same(`
    const a = id([3, 1, 2]);
    delete Array.prototype.flatMap;
    console.log(typeof a.flatMap, 'flatMap' in Array.prototype);
    try { a.flatMap(id); } catch (e) { console.log(e instanceof TypeError); }
    Array.prototype.every = 5;
    try { a.every(id); } catch (e) { console.log(e instanceof TypeError); }
    Array.prototype.last = function () { return this[this.length - 1]; };
    console.log(a.last(), a.reverse().join());`));

    it("leaves the runtime's own calls alone", () => same(`
    const a = id([1, [2, 3], 'x']); const m = new Map([['k', [1, 2]]]); const am = id(m);
    Array.prototype.push = function () { throw new Error('push'); }; Array.prototype.join = function () { return 'mine'; };
    Map.prototype.get = function () { return 'g'; }; String.prototype.slice = function () { return 's'; }; String.prototype.replace = function () { return 'r'; };
    console.log(JSON.stringify({ a: [1, 2, { b: [3] }], s: 'q"q' }), JSON.stringify(a));
    const n = new Map(); n.set('z', 1); n.set('y', 2); const k = []; for (const e of n) { k[k.length] = e[0]; } console.log(k.length, k[0], k[1], n.size);
    console.log(am.get('k'), am.has('k'), am.size, id('abcd').slice(1), id('abc').toUpperCase());
    console.log(id([4, 5, 6]).map((x) => x + 1).length, id([1, 2, 3]).filter((x) => x > 1).length, Object.keys({ a: 1, b: 2 }).length, id('a,b').split(',').length);
    console.log(a.toString(), [...id([7, 8])].length, id([9]).concat([1, 2]).length);`));

    it('of Object.prototype, where the kind of value has none of its own', () => same(`
    Object.prototype.toString = function () { return 'O'; }; Object.prototype.valueOf = function () { return 'V'; };
    console.log(id([1, 2]).toString(), id('s').toString(), id(5).toString(), id(true).toString(), id({}).toString(), id(new Map()).toString(), id(/a/).toString());
    console.log(id({}).valueOf(), id([1]).valueOf(), id('s').valueOf(), id(5).valueOf());
    Object.prototype.hasOwnProperty = function () { return 'H'; }; console.log(id([1]).hasOwnProperty(0), id({ a: 1 }).hasOwnProperty('a'), id('s').hasOwnProperty('length'));`));

    it('of Set, RegExp, typed arrays and what they share', () => same(`
    Set.prototype.has = function (x) { return 'S' + x; }; console.log(id(new Set([1])).has(1), id(new Map([[1, 1]])).has(1));
    RegExp.prototype.test = function () { return 'T'; }; console.log(id(/a/).test('a'));
    Uint8Array.prototype.at = function () { return 'U'; }; console.log(id(new Uint8Array([1, 2])).at(0), id(new Uint16Array([1, 2])).at(0));
    const T = Object.getPrototypeOf(Uint8Array.prototype); T.indexOf = function () { return 'TA'; }; console.log(id(new Uint16Array([1, 2])).indexOf(2), id([1, 2]).indexOf(2));`));

    it('calls the others with any number of arguments', () => same(`
    const p = Array.prototype; const a = id([1]); console.log(a.push(2, 3, 4, 5, 6, 7, 8, 9, 10, 11)); p.pop = function () { return 'P'; }; console.log(a.push(1, 2, 3, 4, 5, 6, 7, 8, 9, 10), a.pop(), a.length);
    const push = p.push; p.push = function (x) { return push.call(this, x, x); }; console.log(a.push(1), a.length); const f = a.push; console.log(f === p.push);`));
});
