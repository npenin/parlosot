/**
 * An iterator of a `Map` or a `Set` held as an `any`, or asked for on a collection held as one: the same object as in typed code.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-iterator-any.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('an iterator of a collection held as an any', () =>
{
    const run = (source: string, entry?: string): string => runProgram(source, {}, entry).trimEnd();
    const typed = (body: string): string => run(`export function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`);

    it('has next, wherever it comes from', () => assert.strictEqual(typed(`
    const map = new Map<string, number>([['k', 1]]), held: any = map;
    const keys: any = map.keys(), values: any = map.values(), entries: any = map.entries();
    console.log(keys.next().value, keys.next().done, values.next().value + 1, entries.next().value[1]);
    console.log(held.keys().next().value, held.values().next().value + 1, held.entries().next().value[0], held.keys().next().done);`), 'k true 2 1\nk 2 k false'));

    it('reads the slots of a collection of integers, texts, booleans and objects', () => assert.strictEqual(typed(`
    const integers: any = new Map<i32, u8>([[-3 as i32, 200 as u8]]).entries();
    const flags: any = new Set<boolean>([true]).values(), objects: any = new Set<{ n: number }>([{ n: 5 }]).values();
    const lists: any = new Map<string, i32[]>([['a', [7 as i32]]]).values(), maps: any = new Set<Map<string, number>>([new Map<string, number>([['q', 4]])]).values();
    const pair = integers.next().value;
    console.log(pair[0], pair[1], flags.next().value === true, objects.next().value.n, lists.next().value[0], maps.next().value.get('q'));`), '-3 200 true 5 7 4'));

    it('is walked by for..of, a spread, a pattern, Array.from and a constructor', () => assert.strictEqual(typed(`
    const held: any = new Map<string, number>([['a', 1], ['b', 2]]);
    let text = '';
    for (const [key, value] of held.entries()) text += key + value;
    const keys: any = held.keys();
    const [first] = held.values();
    const copy = new Set<any>(held.values()), again = new Map<any, any>(held.entries());
    console.log(text, [...keys].join(), first, Array.from(held.keys()).join(), copy.size, again.get('b'));`), 'a1b2 a,b 1 a,b 2 2'));

    it('sees the changes of the collection and leaves the rest when a loop stops', () => assert.strictEqual(typed(`
    const held: any = new Map<string, number>([['a', 1], ['b', 2]]);
    const keys = held.keys();
    for (const key of keys) { console.log(key); break; }
    held.delete('a'); held.set('c', 3);
    console.log(keys.next().value, keys.next().value, keys.next().done);
    held.set('d', 4);
    console.log(keys.next().done);`), 'a\nb c true\ntrue'));

    it('has the helpers of an iterator', () => assert.strictEqual(typed(`
    const held: any = new Set<number>([1, 2, 3, 4]);
    const seen: any[] = [];
    held.values().forEach((value: any, index: any) => seen.push(value * 10 + index));
    console.log(held.values().map((v: any) => v * 2).toArray().join(), held.values().filter((v: any) => v > 2).next().value, seen.join());
    console.log(held.values().some((v: any) => v === 3), held.values().every((v: any) => v < 4), held.values().find((v: any) => v > 1));`), '2,4,6,8 3 10,21,32,43\ntrue false 2'));

    it('has no length, and a member it does not have is undefined', () => assert.strictEqual(typed(`
    const keys: any = new Map<string, number>([['a', 1]]).keys();
    console.log(keys.length, keys.size, typeof keys, Array.isArray(keys), keys === keys);`), 'undefined undefined object false true'));

    it('is what the iterator of a class may be', () => assert.strictEqual(run(`
class Names { names = new Set<string>(['x', 'y']); [Symbol.iterator](): SetIterator<string> { return this.names.values(); } }
export function main(): i32
{
    const list = new Names(); let text = '';
    for (const name of list) text += name;
    const held: any = list;
    for (const name of held) text += name;
    console.log(text, [...held].length);
    return 0 as i32;
}`), 'xyxy 2'));

    it('knows what a filtered or mapped one holds', () => assert.strictEqual(typed(`
    const map = new Map<string, i32>([['a', 3 as i32], ['b', 4 as i32]]);
    const values: any = map.values().filter(v => true), keys: any = map.keys().filter(k => k === 'b'), mapped: any = map.values().map(v => v);
    console.log([...values].join(), [...keys].join(), mapped.next().value);
    const entries: any = map.entries().filter(e => true), entry: any = entries.next().value;
    console.log(entry[0], entry[1]);
    const lengths: any = new Set<string>(['ab', 'c']).values().map(v => v.length);
    console.log([...lengths].join());`), '3,4 b 3\na 3\n2,1'));
});
