/**
 * In plain JavaScript a method the program puts in a built-in prototype may give a value of any type: the call reads it as it is. In TypeScript the call keeps its
 * type, and a value that does not fit is a TypeError (replaced-typed-calls.test.ts). A program that names no built-in prototype keeps the types of its calls.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-method-any-result.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const run = (source: string, files: Record<string, string> = {}): string[] => runProgram(source, files, 'main.js').trimEnd().split('\n');

describe('the result of a replaced built-in method in plain JavaScript', () =>
{
    it('any type, for arrays, text, numbers, booleans and collections', () => assert.deepStrictEqual(run(`
const xs = [3, 1, 2], s = "hello", m = new Map([["k", 1]]), n = 255, st = new Set([1]);
function all() {
  console.log(xs.indexOf(1), xs.includes(2), xs.join("-"), s.charCodeAt(0), s.toUpperCase(), s.replace("l", "L"), m.get("k"), m.has("k"), n.toString(16), st.has(1), true.toString());
  console.log(typeof xs.indexOf(1), xs.map(x => x + 1).length, xs.forEach(x => x));
}
all();
Array.prototype.indexOf = function () { return "text"; }; Array.prototype.map = function (f) { return { length: "L" + f(this.length) }; };
Array.prototype.includes = () => 0; Array.prototype.join = () => [1]; Array.prototype.forEach = () => 7;
String.prototype.charCodeAt = () => undefined; String.prototype.toUpperCase = function () { return this.length; }; String.prototype.replace = () => ({ r: 1 });
Map.prototype.get = () => "got"; Map.prototype.has = () => undefined; Set.prototype.has = () => "h"; Number.prototype.toString = r => [r]; Boolean.prototype.toString = () => 3;
all();
`), ['1 true 3-1-2 104 HELLO heLlo 1 true ff true true', 'number 3 undefined', 'text 0 [ 1 ] undefined 5 { r: 1 } got undefined [ 16 ] h 3', 'string L4 7']));

    it('behind ?., the rest of the chain is skipped', () => assert.deepStrictEqual(run(`
Array.prototype.reverse = function () { return "r"; };
function show(xs) { console.log(xs?.slice(1).join("+")); }
let none; const ys = [1, 2, 3];
console.log(none?.slice(1).join(), ys?.slice(1).join("+"), ys.reverse());
`), ['undefined 2+3 r']));

    it('a module that names no prototype, imported by one that does, in a cycle too', () => assert.deepStrictEqual(run(`
import { find } from './lib.js';
export function wanted() { return 2; }
Array.prototype.indexOf = function () { return "text"; };
console.log(find());
`, { 'lib.js': `import { wanted } from './main.js';
export function find() { const ys = [1, 2, 3]; return ys.indexOf(2); }
` }), ['text']));

    it('the prototype of a class of the program changes nothing: the calls keep their types', () => assert.deepStrictEqual(run(`
class A { }
A.prototype.twice = function () { return 2; };
const xs = [3, 1, 2]; const at = xs.indexOf(1);
console.log(at + 1, xs.map(x => x * 2).join());
`), ['2 6,2,4']));
});
