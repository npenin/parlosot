import { describe, it } from 'node:test';
import { sameAsNode as same } from './same-as-node.js';

const f = `function f(...a) { return a.length + ':' + a.map(function (x) { return String(x); }).join(); }`;

describe('a spread in a call, in JavaScript, of what is no array', () =>
{
    it('gives the elements of a Set or a Map, and of their iterators', () => same(`${f}
    const s = new Set(['a', 'b']), m = new Map([[1, 'x'], [2, 'y']]);
    console.log(f('p', ...s), f(...s.values()), f(...m.keys(), ...m.values()), f(...m, 0), f(...[...s, 3]));`));

    it('gives the elements of a typed array and of a string', () => same(`${f}
    const bytes = new Uint8Array([4, 5]);
    console.log(f(...new Float32Array([1.5, 2]), 'z'), f(...bytes), [...new Uint8Array([4, 5])].length, f(...'ab', 1));`));

    it('gives the values of a generator and of an iterable object', () => same(`${f}
    function* g() { yield 1; yield 'q'; }
    class I { [Symbol.iterator]() { let n = 0; return { next() { n++; return { done: n > 2, value: n }; } }; } }
    console.log(f(...g(), ...g()), [...g(), 'z'].length, f(...new I(), 'z'));`));
});
