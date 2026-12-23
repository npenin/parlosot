import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
type Maybe = number | undefined;
class Item { n = 3; }
function note(n: number): void { console.log('note', n); }
function returned(n: Maybe): void { return n && note(n); }
function returnedOr(n: Maybe): void { return n || note(5); }
function returnedNullish(n: Maybe): void { return n ?? note(6); }
function statements(n: Maybe): void { n && note(n); n || note(7); n ?? note(8); }
function booleans(b: boolean): void { b && note(1); b || note(2); return b && note(3); }
function strings(s: string): void { return s && note(s.length); }
function objects(o: Item | undefined): void { return o && note(o.n); }
function several(n: number, m: number): void { n && m && note(n + m); (n > 1 && m) || note(9); }
function values(n: Maybe, s: string, b: boolean, o: Item | undefined): void
{
    const and = n && note(10);
    console.log(and);
    const or = n || note(11);
    console.log(or);
    const nullish = n ?? note(12);
    console.log(nullish);
    const text = s && note(13);
    console.log(text === '', text === undefined);
    const flag = b && note(14);
    console.log(flag);
    const object = o && note(15);
    console.log(object === undefined);
    const absent = n && undefined;
    console.log(absent);
}
function each(list: { source?: Item }[]): void { list.forEach(entry => entry.source && note(entry.source.n)); }
function ternary(n: number): void { return n > 1 ? note(1) : note(2); }
export function main(): number
{
    for (const n of [1, 0, undefined])
    {
        returned(n); returnedOr(n); returnedNullish(n); statements(n);
        values(n, n ? 'ab' : '', !!n, n ? new Item() : undefined);
    }
    booleans(true); booleans(false); strings('abc'); strings(''); objects(new Item()); objects(undefined);
    several(1, 2); several(2, 3); several(0, 1); ternary(1); ternary(2);
    each([{ source: new Item() }, {}]);
    return 0;
}
`;

describe('a call that gives nothing as an operand of `&&`, `||` and `??`', () =>
{
    it('is only made when it is reached, and is worth `undefined`, as in Node', () =>
    {
        assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
    });
});
