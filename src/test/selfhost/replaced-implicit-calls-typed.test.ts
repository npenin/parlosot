/**
 * What JavaScript calls without it being written (`for..of`, `...x`, `const [a] = x`, templates, `String(x)`), in typed code and in plain JavaScript whose types are
 * known, once the program replaced the method in a built-in prototype. The expected texts are Node's; what does not fit the types of typed code is a `TypeError`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-implicit-calls-typed.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const typed = (functions: string, body: string): string => runProgram(`${functions}
const seven = function* (): any { yield 7; yield 8; yield 9; };
const change = (prototype: any, name: any, value: any): void => { prototype[name] = value; };
const attempt = (run: () => any): string => { try { return String(run()); } catch (e) { return 'threw ' + (e instanceof TypeError); } };
export function main(): i32
{
${body}
    return 0 as i32;
}
`, {}, 'main.ts').trimEnd();

const plain = (body: string): string => runProgram(body, {}, 'main.js').trimEnd();

describe('calls that are not written, in typed code', () =>
{
    it('walk an array as the prototype says now', () => assert.strictEqual(typed(`
function sum(xs: number[]): number { let t = 0; for (const x of xs) t += x; return t; }
function taken(xs: number[]): number { const [a, ...rest] = xs; return a * 10 + rest.length; }
function most(xs: number[]): number { return Math.max(...xs, 1); }`, `
    const xs = [1, 2], own = (Array.prototype as any)[Symbol.iterator];
    console.log(sum(xs), taken(xs), most(xs), [0, ...xs].length, Array.from(xs).length, new Set<number>(xs).size);
    change(Array.prototype, Symbol.iterator, seven);
    console.log(sum(xs), taken(xs), most(xs), [0, ...xs].length, Array.from(xs).length, new Set<number>(xs).size);
    change(Array.prototype, Symbol.iterator, own);
    console.log(sum(xs), taken(xs), most(xs), [0, ...xs].length, Array.from(xs).length, new Set<number>(xs).size);`),
        '3 11 2 3 2 2\n24 72 9 4 3 3\n3 11 2 3 2 2'));
    it('ask the iterator for one element at a time', () => assert.strictEqual(typed(`
function first(xs: number[]): number { for (const x of xs) return x; return -1; }
function odd(xs: number[]): number { let t = 0; for (const x of xs) { if (x === 8) continue; t += x; } return t; }`, `
    const steps: number[] = [];
    change(Array.prototype, Symbol.iterator, function* (): any { steps.push(1); yield 7; steps.push(2); yield 8; steps.push(3); yield 9; });
    console.log(first([1]), steps.length, odd([1]), steps.length);`), '7 1 16 4'));
    it('walk strings, collections and typed arrays', () => assert.strictEqual(typed(`
function text(s: string): string { let t = ''; for (const c of s) t += c + '.'; return t + [...s].length; }
function entries(m: Map<string, number>): string { let t = ''; for (const [k, v] of m) t += k + v; return t; }
function keys(m: Map<string, number>): string { let t = ''; for (const k of m.keys()) t += k; return t; }
function values(s: Set<number>): string { let t = ''; for (const v of s) t += v + '.'; return t + [...s].length; }
function bytes(b: Uint8Array): number { let t = 0; for (const v of b) t += v; return t; }`, `
    const m = new Map<string, number>([['k', 1]]), s = new Set<number>([4]), b = new Uint8Array([1, 2]);
    console.log(text('ab'), entries(m), keys(m), values(s), bytes(b));
    change(String.prototype, Symbol.iterator, function* (): any { yield 'x'; });
    change(Map.prototype, Symbol.iterator, function* (): any { yield ['q', 5]; });
    change(Map.prototype, 'keys', function* (): any { yield 'K'; });
    change(Set.prototype, Symbol.iterator, seven);
    change(Uint8Array.prototype, Symbol.iterator, seven);
    console.log(text('ab'), entries(m), keys(m), values(s), bytes(b));`), 'a.b.2 k1 k 4.1 3\nx.1 q5 K 7.8.9.3 24'));
    it('refuse an element of another type', () => assert.strictEqual(typed(`
interface Point { x: number }
function words(ws: string[]): string { let t = ''; for (const w of ws) t += w; return t; }
function points(ps: Point[]): number { let t = 0; for (const p of ps) t += p.x; return t; }
function flags(bs: boolean[]): number { let t = 0; for (const b of bs) if (b) t++; return t; }
function pair(p: [string, number]): string { const [a, b] = p; return a + b; }`, `
    change(Array.prototype, Symbol.iterator, function* (): any { yield 't'; yield 2; });
    console.log(attempt(() => words(['a'])), attempt(() => points([{ x: 1 }])), attempt(() => flags([true])), attempt(() => [...[1, 2]].length), pair(['a', 1]));`),
        'threw true threw true threw true threw true t2'));
    it('are seen in a generator', () => assert.strictEqual(typed(`
function* doubled(xs: number[]): Generator<number> { for (const x of xs) yield x * 2; }`, `
    let t = 0; for (const x of doubled([1, 2])) t += x;
    change(Array.prototype, Symbol.iterator, seven);
    for (const x of doubled([1, 2])) t += x;
    console.log(t);`), '54'));
    it('give the text the prototype says now, but not for a primitive', () => assert.strictEqual(typed(`
interface Point { x: number }
class Box { k = 1; }
class Named { toString(): string { return 'N'; } }
function texts(xs: number[], p: Point, b: Box, n: Named, m: Map<string, number>): string { return \`\${xs}|\${p}|\${b}|\${n}|\${m}|\` + String(xs) + String(p) + [xs, xs].join('/'); }
function primitives(n: number, s: string, b: boolean): string { return \`\${n}\${s}\${b}\` + String(n); }`, `
    const m = new Map<string, number>();
    console.log(texts([1, 2], { x: 1 }, new Box(), new Named(), m));
    change(Object.prototype, 'toString', () => 'O');
    change(Array.prototype, 'toString', () => 'A');
    change(Number.prototype, 'toString', () => 'no');
    change(String.prototype, 'toString', () => 'no');
    change(Boolean.prototype, 'toString', () => 'no');
    console.log(texts([1, 2], { x: 1 }, new Box(), new Named(), m), primitives(5, 's', true));`),
        '1,2|[object Object]|[object Object]|N|[object Map]|1,2[object Object]1,2/1,2\nA|O|O|N|O|AOA/A 5strue5'));
    it('are the ones of the runtime in a native file', () => assert.strictEqual(runProgram(`import { total } from './native.js';
export function main(): i32
{
    (Array.prototype as any)[Symbol.iterator] = function* (): any { yield 7; };
    console.log(total([1, 2]));
    return 0 as i32;
}
`, { 'native.ts': `'use native';
export function total(xs: number[]): number { let t = 0; for (const x of xs) t += x; return t; }
` }, 'main.ts').trimEnd(), '3'));
});

describe('calls that are not written, in plain JavaScript', () =>
{
    it('take whatever the iterator gives', () => assert.strictEqual(plain(`
const local = [1, 2], words = ['a'], m = new Map([['k', 1]]);
const run = () => { let t = ''; for (const x of local) t += x + ';'; for (const x of words) t += x + ';'; const [a, b] = local; return t + a + b + [...local].join() + Array.from(words).join() + new Set(local).size; };
console.log(run());
Array.prototype[Symbol.iterator] = function* () { yield 'one'; yield true; yield { toString() { return 'o'; } }; };
console.log(run());
`), '1;2;a;121,2a2\none;true;o;one;true;o;onetrueone,true,oone,true,o3'));
    it('walk the iterators of a collection', () => assert.strictEqual(plain(`
const m = new Map([['k', 1]]), s = new Set([4]);
const run = () => { let t = ''; for (const k of m.keys()) t += k; for (const v of s.values()) t += v; return t; };
console.log(run());
Map.prototype.keys = function* () { yield 'one'; yield 2; };
console.log(run());
`), 'k4\none24'));
    it('copy an array that Array.from is given', () => assert.strictEqual(plain(`
const xs = [1, 2]; Array.prototype.extra = 1;
const other = Array.from(xs); other.push(3);
console.log(xs.length, other.length);
`), '2 3'));
    it('keep collections in an array, and what closures share', () => assert.strictEqual(plain(`
const S = new Set([5, 6]), M = new Map([['k', 1]]);
function run() {
  const set = S, [held] = [M], spread = [...[M]][0];
  const text = () => { let t = ''; for (const v of set) t += v; return t; };
  const count = () => [...set].length;
  return text() + '|' + count() + '|' + held.get('k') + spread.get('k');
}
console.log(run());
Set.prototype[Symbol.iterator] = function* () { yield 'one'; };
console.log(run());
`), '56|2|11\none|1|11'));
    it('take the entry of a map as the prototype of an array says', () => assert.strictEqual(plain(`
const M = new Map([['k', 1]]);
const run = () => { let t = ''; for (const [k, v] of M) t += k + v; return t; };
console.log(run());
Array.prototype[Symbol.iterator] = function* () { yield 'one'; yield true; };
console.log(run());
`), 'k1\nonetrue'));
});
