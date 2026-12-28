/** The value of `a ??= b`, `a ||= b` and `a &&= b` where `a` may be absent: it is what `a` holds afterwards, of the type of `a`. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const declarations = `
interface Item { n: number; }
interface Holder
{
    items?: Item[] | undefined; short?: Item[]; nul: Item[] | null; both?: Item[] | null | undefined; names?: string[] | undefined;
    loose?: any[] | undefined; mixed?: (number | string)[] | undefined; k?: number | undefined; zero?: number | null; flag?: boolean | undefined;
    text?: string | null; hook?: ((x: number) => number) | undefined; one?: Item | undefined; m?: Map<string, number> | undefined; s?: Set<string> | undefined;
}
const empty = (): Holder => ({ nul: null });
const full = (): Holder => ({ nul: [{ n: 1 }], items: [{ n: 1 }], both: [{ n: 1 }], names: ['a'], k: 7, zero: 0, flag: false });
`;

/** what each function gives for a holder that has nothing, then for one that has everything */
const run = (body: string, names: string[], entry = 'main.tsn'): string[] =>
    runProgram(`${declarations}${body}\nexport function main(): i32\n{\n${names.map(name => `    console.log(${name}(empty()), ${name}(full()));`).join('\n')}\n    return 0 as i32;\n}\n`, {}, entry).trim().split('\n');

describe('the value of a logical assignment', () =>
{
    for (const entry of ['main.tsn', 'main.ts'])
        it(`is the array of the target, whatever the literal holds (${entry})`, () =>
        {
            assert.deepEqual(run(`
function kept(h: Holder): number { const l = h.items ??= []; l.push({ n: 1 }); return h.items.length * 10 + l.length; }
function direct(h: Holder): number { (h.items ??= []).push({ n: 1 }); return h.items.length; }
function short(h: Holder): number { const l = h.short ??= []; l.push({ n: 1 }); return l.length; }
function or(h: Holder): number { const l = h.items ||= []; l.push({ n: 1 }); (h.items ||= []).push({ n: 2 }); return l.length; }
function and(h: Holder): number { const l = h.items &&= []; if (!l) return -1; l.push({ n: 1 }); return l.length; }
function nul(h: Holder): number { const l = h.nul ??= []; l.push({ n: 1 }); (h.nul ??= []).push({ n: 1 }); return l.length; }
function both(h: Holder): number { const l = h.both ??= []; l.push({ n: 1 }); return l.length; }
function filled(h: Holder): number { const l = h.items ??= [{ n: 5 }, { n: 6 }]; l.push({ n: 1 }); return l[0]!.n * 10 + l.length; }
function names(h: Holder): string { const l = h.names ??= []; l.push('b'); return l.join(); }
function loose(h: Holder): number { const l = h.loose ??= [1, 'b']; l.push(true); return l.length; }
function mixed(h: Holder): string { const l = h.mixed ??= [1]; l.push('ab'); return l.join(); }`,
            ['kept', 'direct', 'short', 'or', 'and', 'nul', 'both', 'filled', 'names', 'loose', 'mixed'], entry),
            ['11 22', '1 2', '1 1', '2 3', '-1 1', '2 3', '1 2', '53 12', 'b a,b', '3 3', '1,ab 1,ab']);
        });

    it('is the array of a variable, an element or a field', () =>
    {
        assert.deepEqual(run(`
function local(h: Holder): number { let v: Item[] | undefined = h.items; const l = v ??= []; l.push({ n: 1 }); (v ??= []).push({ n: 1 }); return v.length * 10 + l.length; }
function localNull(h: Holder): number { let v: Item[] | null = h.nul; const l = v ??= []; l.push({ n: 1 }); return l.length; }
function element(h: Holder): number { const xs: (Item[] | undefined)[] = [h.items]; const l = xs[0] ??= []; l.push({ n: 1 }); (xs[0] ??= []).push({ n: 1 }); return xs[0]!.length; }
function key(h: Holder): number { const xs: Record<string, Item[] | undefined> = { a: h.items }; const l = xs['a'] ??= []; l.push({ n: 1 }); return xs['a']!.length; }
class Own { list: Item[] | undefined; constructor(h: Holder) { this.list = h.items; } add(): number { (this.list ??= []).push({ n: 1 }); return this.list.length; } }
function field(h: Holder): number { const o = new Own(h); o.add(); return o.add(); }
let calls = 0;
function once(h: Holder): number { calls = 0; const next = (): Holder => { calls++; return h; }; (next().items ??= []).push({ n: 1 }); return calls * 100 + h.items!.length; }`,
        ['local', 'localNull', 'element', 'key', 'field', 'once']), ['22 33', '1 2', '2 3', '1 2', '2 3', '101 102']);
    });

    it('is a number, a boolean, a string, an object or a function', () =>
    {
        assert.deepEqual(run(`
function coalesced(h: Holder): number { const l = h.k ??= 3; return l * 10 + 1; }
function zero(h: Holder): number { const l = h.zero ??= 3; return l * 10 + 1; }
function local(h: Holder): number { let k: number | undefined = h.k; const l = k ??= 3; return l * 10 + k; }
function element(h: Holder): number { const xs: (number | undefined)[] = [h.k]; const l = xs[0] ??= 3; return l * 10 + xs[0]!; }
function or(h: Holder): number { const l = h.k ||= 4; return l * 10; }
function and(h: Holder): number { const l = h.k &&= 5; return (l ?? 0) * 100 + (h.k ?? 1); }
function flag(h: Holder): boolean { const l = h.flag ??= true; return l; }
function text(h: Holder): number { const l = h.text ??= 'abc'; return l.length; }
function one(h: Holder): number { const l = h.one ??= { n: 3 }; return l.n + (h.one ??= { n: 9 }).n; }
function hook(h: Holder): number { const f = h.hook ??= x => x + 1; return f(2); }
function collections(h: Holder): number { (h.s ??= new Set()).add('a'); (h.m ||= new Map()).set('a', 4); return h.s.size + h.m.get('a')!; }`,
        ['coalesced', 'zero', 'local', 'element', 'or', 'and', 'flag', 'text', 'one', 'hook', 'collections']),
        ['31 71', '31 1', '33 77', '33 77', '40 70', '1 505', 'true false', '3 3', '6 6', '3 3', '5 5']);
    });

    it('is the number, the string or the array of a target that is never absent', () =>
    {
        assert.deepEqual(run(`
interface Plain { n: number; s: string; list: number[]; }
const plain = (h: Holder): Plain => ({ n: h.k ? 1 : 0, s: h.k ? 'a' : '', list: [1] });
function and(h: Holder): number { const p = plain(h); return (p.n &&= 5) * 10 + p.n; }
function or(h: Holder): number { const p = plain(h); return (p.n ||= 5) * 10 + p.n; }
function text(h: Holder): string { const p = plain(h); return (p.s &&= 'bc') + '|' + (p.s ||= 'd'); }
function list(h: Holder): number { const p = plain(h); (p.list &&= []).push(4); (p.list ||= []).push(5); return p.list.length; }
function local(h: Holder): number { let n = h.k ? 1 : 0; const l = n &&= 5; return l * 10 + n; }
function printed(h: Holder): number { const p = plain(h); console.log(p.n &&= 5, p.n ||= 6); return p.n; }`,
        ['and', 'or', 'text', 'list', 'local', 'printed']), ['0 55', '55 11', '|d bc|bc', '2 2', '0 55', '0 6', '5 5', '6 5']);
    });

    it('may still be absent when what is assigned may be', () =>
    {
        assert.deepEqual(run(`
function other(h: Holder): number { const l = h.both ??= h.items; return l ? l.length : 5; }
function either(h: Holder): string { let v: string | number | undefined = h.k; const l = v ??= 'abc'; return typeof l === 'string' ? l : 'n' + l; }`,
        ['other', 'either']), ['5 1', 'abc n7']);
    });

    it('follows JavaScript in a `.js` file', () =>
    {
        assert.deepEqual(runProgram(`
function f(c) { const l = c.lists ??= []; l.push(1); (c.lists ??= []).push(2); (c.o ||= []).push(3); let v; (v ??= []).push(1); const xs = []; (xs[0] ??= []).push(4); return [l.length, c.o.length, v.length, xs[0].length].join(); }
console.log(f({}), f({ lists: [1] }));
const top = { n: 1 }; const k = top.a ??= []; k.push(1); (top.a &&= [5, 6]).push(7); console.log(k.length, top.a.length, top.n &&= 5, top.z &&= 5);
`, {}, 'main.js').trim().split('\n'), ['2,1,1,1 3,1,1,1', '1 3 5 undefined']);
    });
});
