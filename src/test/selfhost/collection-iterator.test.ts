import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const program = (body: string): string => `
import { puts } from 'std:libc';
export function main(): i32
{
    const set = new Set<string>(['a', 'bb', 'ccc']);
    const map = new Map<string, number>([['x', 1], ['y', 2]]);
    ${body}
    return 0 as i32;
}
`;

describe('the iterator of `values()`, `keys()` and `entries()`', () =>
{
    const check = (name: string, body: string, expected: string): void =>
    {
        it(name, () => assert.strictEqual(runProgram(program(body)).trim(), expected));
    };

    check('`next()` hands out one value after the other', `
    const values = set.values();
    puts('' + values.next().value);
    puts('' + values.next().value);
    puts('' + values.next().done);
    puts('' + values.next().done);
    puts('' + map.keys().next().value);`, 'a\nbb\nfalse\ntrue\nx');

    check('`for-of` walks what is left', `
    const values = set.values();
    values.next();
    for (const value of values) puts(value);
    for (const key of map.keys()) puts(key);
    for (const [key, value] of map.entries()) puts(key + value);
    for (const value of set) puts(value);`, 'bb\nccc\nx\ny\nx1\ny2\na\nbb\nccc');

    check('spread takes the values', `
    const all = [...set.values(), ...map.keys()];
    puts(all.join(','));
    puts([...set].join('+'));
    puts('' + [...map.values()].length);`, 'a,bb,ccc,x,y\na+bb+ccc\n2');

    check('`Array.from` takes the values, mapped or not', `
    puts(Array.from(set.values()).join(','));
    puts(Array.from(map.values(), n => n * 10).join(','));
    puts(Array.from(set).join(','));
    puts('' + Array.from(map).length);`, 'a,bb,ccc\n10,20\na,bb,ccc\n2');

    check('`map`, `filter` and `toArray`', `
    puts(set.values().map(value => value + '!').toArray().join(','));
    puts(set.values().filter(value => value.length > 1).toArray().join(','));
    puts(map.entries().map(entry => entry[0] + entry[1]).toArray().join(','));
    for (const n of map.values().map(n => n + 1)) puts('' + n);`, 'a!,bb!,ccc!\nbb,ccc\nx1,y2\n2\n3');

    check('`some` and `find`', `
    puts('' + set.values().some(value => value === 'bb'));
    puts('' + set.values().some(value => value === 'z'));
    puts('' + (set.values().find(value => value.length === 3) === 'ccc'));
    puts('' + (map.keys().find(key => key === 'y') === 'y'));`, 'true\nfalse\ntrue\ntrue');

    check('new collections are made from an iterator', `
    const copy = new Set<string>(set.values());
    const keys = new Set<string>(map.keys());
    const twice = new Map<string, number>(map.entries());
    puts('' + copy.size + keys.has('y') + twice.get('y'));`, '3true2');

    // TypeScript allows of these only what an iterator and an array share
    check('an iterator `??` an empty array', `
    const none = (m: Map<string, number> | undefined): number => { let t = 0; for (const [, value] of m?.entries() ?? []) t += value; return t; };
    puts('' + none(map));
    puts('' + none(undefined));`, '3\n0');

    check('an iterator or an array from a ternary', `
    const own = new Set<number>([7, 8]);
    const items: number[] = [9];
    for (const value of own.has(7) ? own.values() : items) puts('' + value);
    for (const value of own.has(1) ? own.values() : items) puts('' + value);`, '7\n8\n9');

    check('the iterator of a collection that nothing types', `
    const walk = (o: Record<string, unknown>): void =>
    {
        const p = o['p'];
        for (const value of p instanceof Map ? p.values() : Array.isArray(p) ? p : []) puts(String(value));
    };
    walk({ p: new Map<string, string>([['a', 'x']]) });
    walk({ p: ['y', 'z'] });
    walk({});`, 'x\ny\nz');
});
