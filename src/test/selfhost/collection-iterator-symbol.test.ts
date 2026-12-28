/**
 * `x[Symbol.iterator]()` on a `Map`, a `Set`, an iterator of one, and on an `any` that holds one.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-iterator-symbol.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a call of Symbol.iterator on a collection', () =>
{
    const typed = (body: string): string => runProgram(`export function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`, {}, 'main.ts').trimEnd();

    it('gives the entries of a Map, the values of a Set and an iterator itself', () => assert.strictEqual(typed(`
    const map = new Map<string, number>([['a', 1], ['b', 2]]), set = new Set<number>([4]);
    for (const [k, v] of map[Symbol.iterator]()) console.log(k, v + 1);
    console.log(set[Symbol.iterator]().next().value + 1, [...map[Symbol.iterator]()].length);
    const it = set.values();
    console.log(it[Symbol.iterator]() === it);`), 'a 2\nb 3\n5 2\ntrue'));

    it('gives the same on an any', () => assert.strictEqual(typed(`
    const map: any = new Map<string, number>([['a', 1]]), set: any = new Set<number>([4]);
    console.log(map[Symbol.iterator]().next().value[1], set[Symbol.iterator]().next().value);
    const it = map.keys();
    console.log(it[Symbol.iterator]() === it, it.next().value);`), '1 4\ntrue a'));

    it('gives the same in JavaScript', () => assert.strictEqual(runProgram(`
const map = new Map([['a', 1]]), set = new Set([3]);
console.log(map[Symbol.iterator]().next().value[0], set[Symbol.iterator]().next().value);
const it = set.values();
console.log(it[Symbol.iterator]() === it);
`, {}, 'main.js').trimEnd(), 'a 3\ntrue'));
});
