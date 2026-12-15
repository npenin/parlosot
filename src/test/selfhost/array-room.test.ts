/**
 * Arrays of a known size are built with exactly that room (`ECMAScriptArray.withRoom`): they grow like any other afterwards.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/array-room.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const program = (body: string): string => `
import { puts } from 'std:libc';
export function main(): i32
{
    const map = new Map<string, string>([['x', '1'], ['y', '2']]);
    const set = new Set<string>(['a', 'b']);
    ${body}
    return 0 as i32;
}
`;

describe('arrays built with the room they need', () =>
{
    const check = (name: string, body: string, expected: string): void =>
    {
        it(name, () => assert.strictEqual(runProgram(program(body)).trim(), expected));
    };

    check('`map`, `slice`, `values` and `concat` grow afterwards', `
    const source: string[] = ['a', 'b', 'c'];
    for (const result of [source.map(v => v), source.slice(), source.values(), source.concat()])
    {
        for (const more of ['d', 'e', 'f', 'g', 'h']) result.push(more);
        puts(result.join(''));
    }
    const both = source.concat(['d'], [], ['e']);
    both.push('f');
    puts(both.join(''));
    const none = source.slice(2, 1);
    none.push('z');
    puts(none.join('') + source.join(''));`, 'abcdefgh\nabcdefgh\nabcdefgh\nabcdefgh\nabcdef\nzabc');

    check('the pairs of `entries` grow and shrink', `
    for (const pair of map)
    {
        puts(pair[0] + pair[1]);
    }
    const names: string[] = ['n'];
    for (const [index, name] of names.entries()) puts(index + name);
    for (const value of set) puts(value);
    const keys = [...map.keys()];
    keys.push('z');
    keys.pop();
    keys.push('w');
    puts(keys.join(''));`, 'x1\ny2\n0n\na\nb\nxyw');

    check('what `toArray` gives away is not walked again', `
    const values = set.values();
    const taken = values.toArray();
    taken.push('c');
    puts('' + values.next().done);
    puts('' + values.toArray().length);
    puts(taken.join('') + set.size);`, 'true\n0\nabc2');

    check('`Object.keys`, `values` and `entries` grow afterwards', `
    const record: Record<string, string> = { k: 'v', l: 'w' };
    const keys = Object.keys(record);
    keys.push('m');
    keys.push('n');
    keys.push('o');
    puts(keys.join(''));
    const values = Object.values(record);
    values.push('x');
    puts(values.join(''));
    for (const [key, value] of Object.entries(record)) puts(key + value);
    const empty: Record<string, string> = {};
    const nothing = Object.keys(empty);
    nothing.push('q');
    puts(nothing.join(''));`, 'klmno\nvwx\nkv\nlw\nq');
});
