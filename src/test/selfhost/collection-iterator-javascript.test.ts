/**
 * The iterators of a `Map` and a `Set` in plain JavaScript: read and passed on as any other value.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-iterator-javascript.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('an iterator of a collection in JavaScript', () =>
{
    const run = (source: string): string => runProgram(source, {}, 'main.js').trimEnd();
    const uses = `
const map = new Map([['k', 1], ['l', 2]]), set = new Set([5]);
console.log(map.keys().next().value, map.values().next().value + 1, set.values().next().value + 1);
console.log(map.keys().length, map.keys().size, [...map.keys()].join(), Array.from(map.values()).length);
const first = it => it.next().value;
console.log(first(map.keys()), first(set.values()), first(map.entries())[1]);
const it = map.keys(); map.set('m', 3); it.next();
let t = ''; for (const k of it) t += k; console.log(t, it.next().done);
`;
    const expected = 'k 2 6\nundefined undefined k,l 2\nk 5 1\nlm true';

    it('has the members of one, and no other', () => assert.strictEqual(run(uses), expected));
    it('has them in a program that reaches a prototype', () => assert.strictEqual(run(`${uses}if (t === 'none') Array.prototype.x = 1;\n`), expected));
});
