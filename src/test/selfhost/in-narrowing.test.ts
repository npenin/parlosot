import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
interface Items { items: Map<string, number> }
interface Named { name: string }
interface Lists { list: number[] }
interface Sets { set: Set<string> }
interface Maybe { name: string; extra?: number }
class Base { inherited = 5; }
class Derived extends Base { own = 1; }
type Any = Items | Named | Lists | Sets;
function entries(t: Items | Named): void { if ('items' in t) for (const [k, v] of t.items) console.log(k, v); else console.log(t.name.length); }
function one(t: Any): void
{
    if ('items' in t)
        for (const v of t.items.values())
            console.log(v + 1);
    else if ('list' in t)
        for (const n of t.list)
            console.log(n + 1);
    else if ('set' in t)
        for (const s of t.set)
            console.log(s.length);
    else
        console.log(t.name.toUpperCase());
}
function guarded(t: Items | Named): number { if (!('items' in t)) return t.name.length; let sum = 0; for (const v of t.items.values()) sum += v; return sum; }
function both(t: Items | Named): boolean { return 'items' in t && t.items.size > 1 || 'name' in t && t.name === 'n'; }
function chosen(t: Items | Named): string { return 'items' in t ? 'items ' + t.items.size : t.name; }
function optional(t: Maybe | Lists): string { return 'extra' in t ? t.name + t.extra : 'list' in t ? 'list' + t.list.length : t.name; }
function inherited(t: Derived | Named): number { return 'inherited' in t ? t.inherited + t.own : t.name.length; }
function absent(t: Items | undefined): number { return t && 'items' in t ? t.items.size : -1; }
function dynamic(t: any): void { if ('items' in t) console.log(t.items); else console.log('no items'); }
function wide(t: object): boolean { return 'items' in t; }
function named(key: string, t: Record<string, number>): boolean { return key in t; }
function held(o: { t: Items | Named }): number { if ('items' in o.t) return o.t.items.size; return o.t.name.length; }
export function main(): number
{
    const items: Items = { items: new Map<string, number>([['a', 1], ['b', 2]]) };
    const n: Named = { name: 'n' };
    entries(items); entries(n);
    one(items); one(n); one({ list: [1, 2] }); one({ set: new Set<string>(['xyz']) });
    console.log(guarded(items), guarded(n), both(items), both(n), chosen(items), chosen(n));
    console.log(optional({ name: 'm' }), optional({ name: 'm', extra: 3 }), optional({ list: [1] }));
    console.log(inherited(new Derived()), inherited(n), absent(items), absent(undefined));
    dynamic({ items: 1 }); dynamic({});
    console.log(wide(items), wide(n), named('a', { a: 1 }), named('b', { a: 1 }));
    console.log(held({ t: items }), held({ t: n }));
    return 0;
}
`;

describe("`'key' in value`", () =>
{
    it('narrows a union to the members that have the key, and to the others when it is false, as in Node', () =>
    {
        assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
    });
});
