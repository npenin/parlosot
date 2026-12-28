/**
 * What JavaScript calls without it being written (`for..of`, `...x`, templates, `String(x)`, `join`) on a value held as `any`, once the program replaced
 * the method in a built-in prototype. The expected texts are Node's.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/replaced-implicit-calls-any.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const values = `const xs = JSON.parse('[1,2]'), all = JSON.parse('{"text":"ab"}'); const held = { m: new Map([['k', 1]]), s: new Set([4]) };
const dotted = v => { let t = ''; for (const x of v) t += x + '.'; return t; };
const any = v => v, m = any(held.m), s = any(held.s);
`;
const run = (body: string): string => runProgram(values + body, {}, 'main.js').trimEnd();

describe('calls that are not written, on an any', () =>
{
    it('iterate as the prototype says now', () => assert.strictEqual(run(`
const seven = function* () { yield 7; yield 8; };
Array.prototype[Symbol.iterator] = seven;
console.log(dotted(xs), [...xs].length, new Set(xs).size, dotted(all.text));
String.prototype[Symbol.iterator] = seven;
Map.prototype[Symbol.iterator] = seven;
Set.prototype[Symbol.iterator] = seven;
console.log(dotted(all.text), dotted(m), dotted(s), [...all.text].length);
`), '7.8. 2 2 a.b.\n7.8. 7.8. 7.8. 2'));
    it('fail once the iterator is deleted', () => assert.strictEqual(run(`
delete Array.prototype[Symbol.iterator];
try { dotted(xs); } catch (e) { console.log(e instanceof TypeError); }
`), 'true'));
    it('give the text the prototype says now', () => assert.strictEqual(run(`
Object.prototype.toString = () => 'O';
console.log(\`\${m}\`, String(s), \`\${xs}\`, [m, xs].join('|'));
Array.prototype.toString = function () { return 'A' + this.length; };
console.log(\`\${xs}\`, String(xs), '' + xs, [m, xs].join('|'), String([xs, xs]));
`), 'O O 1,2 O|1,2\nA2 A2 A2 O|A2 A2'));
    it('use a replaced join, and convert what a toString gives', () => assert.strictEqual(run(`
Array.prototype.join = () => 'J';
console.log(String(xs));
Array.prototype.toString = () => 5;
console.log(String(xs) + '!');
Array.prototype.toString = () => ({});
try { String(xs); } catch (e) { console.log(e instanceof TypeError); }
`), 'J\n5!\ntrue'));
    it('ask Symbol.toPrimitive first, and valueOf for +', () => assert.strictEqual(run(`
Object.prototype.valueOf = function () { return 'V'; };
console.log('' + xs, String(xs));
Array.prototype[Symbol.toPrimitive] = hint => hint;
console.log(\`\${xs}\`, '' + xs, xs * 1);
`), 'V 1,2\nstring default NaN'));
});
