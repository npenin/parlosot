/**
 * An iterator of a `Map` or a `Set` that is kept while its collection changes: it walks the collection, not a copy of it.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-iterator-changes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const program = (body: string): string => `
export function main(): i32
{
    ${body}
    return 0 as i32;
}
`;

describe('an iterator kept while its collection changes', () =>
{
    const check = (name: string, body: string, expected: string): void =>
    {
        it(name, () => assert.strictEqual(runProgram(program(body)).trimEnd(), expected));
    };

    check('sees the entries added after it was made', `
    const map = new Map<string, number>([['a', 1], ['b', 2]]), set = new Set<string>(['x']);
    const keys = map.keys(), values = map.values(), entries = map.entries(), items = set.values();
    keys.next();
    map.set('c', 3); set.add('y');
    console.log(keys.toArray().join(), values.toArray().join(), entries.toArray().length, [...items].join());`, 'b,c 1,2,3 3 x,y');

    check('sees them when they are added by the loop over it', `
    const map = new Map<number, string>([[1, 'a']]);
    const keys = map.keys();
    let text = '';
    for (const key of keys) { text += key + ';'; if (key < 20) map.set(key + 1, 'n'); }
    console.log(text);`, `${Array.from({ length: 20 }, (_, i) => i + 1).join(';')};`);

    check('leaves the rest to be walked when a loop over it stops', `
    const keys = new Map<string, number>([['a', 1], ['b', 2], ['c', 3]]).keys();
    for (const key of keys) { console.log(key); break; }
    console.log(keys.next().value, keys.next().value, keys.next().done);`, 'a\nb c true');

    check('goes on after the entry it gave, or the one after it, is deleted', `
    const map = new Map<string, number>([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
    const keys = map.keys();
    console.log(keys.next().value);
    map.delete('a');
    console.log(keys.next().value);
    map.delete('c');
    console.log(keys.next().value, keys.next().done);`, 'a\nb\nd true');

    check('gives an entry that was deleted and added again, at the end', `
    const set = new Set<string>(['a', 'b']);
    const values = set.values();
    values.next();
    set.delete('a'); set.add('a');
    console.log(values.next().value, values.next().value, values.next().done);`, 'b a true');

    check('gives what is added after its collection was cleared', `
    const map = new Map<string, number>([['a', 1], ['b', 2]]), set = new Set<number>([1, 2]);
    const entries = map.entries(), values = set.values();
    entries.next(); values.next();
    map.clear(); set.clear();
    map.set('z', 26); set.add(9);
    const entry = entries.next().value!;
    console.log(entry[0] + entry[1], entries.next().done, values.next().value, values.next().done);`, 'z26 true 9 true');

    check('stays finished when an entry is added', `
    const map = new Map<string, number>([['a', 1]]);
    const keys = map.keys(), rest = map.keys(), looped = map.keys();
    keys.next();
    console.log(keys.next().done);
    rest.toArray();
    for (const key of looped) console.log(key);
    map.set('b', 2);
    console.log(keys.next().done, keys.toArray().length, rest.next().done, looped.next().done);`, 'true\na\ntrue 0 true true');

    // (past 8 entries the map has an index, which grows with it: key-index.tsn)
    check('walks a map that grows past its index', `
    const map = new Map<number, number>();
    for (let i = 0; i < 5; i++) map.set(i, i);
    const values = map.values();
    let sum = 0, count = 0;
    for (let s = values.next(); !s.done; s = values.next())
    {
        sum += s.value!; count++;
        if (map.size < 3000) { map.set(map.size, map.size); map.set(map.size, map.size); }
    }
    console.log(sum, count);`, '4501500 3001');

    check('outlives the variable of its map', `
    const made = (): MapIterator<string> => { const map = new Map<string, number>(); for (let i = 0; i < 50; i++) map.set('k' + i, i); return map.keys(); };
    const keys: any = made();
    let garbage = 0;
    for (let i = 0; i < 200000; i++) { const other = new Map<string, number>([['g' + i, i]]); garbage += other.size; }
    let text = '';
    for (const key of keys) text += key.length;
    console.log(text.length, garbage);`, '50 200000');

    check('is itself what its Symbol.iterator gives to a loop, a spread and Array.from', `
    const values = new Set<number>([1, 2, 3]).values();
    for (const value of values) { console.log(value); break; }
    const [second] = values;
    console.log(second, [...values].join(), Array.from(values).length);`, '1\n2 3 0');
});
