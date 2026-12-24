import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

function sameAsNode(source: string): void
{
    assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
}

describe('a native value held as an object type is still that value', () =>
{
    it('is equal to itself, also when the other one is held as `any`', () => sameAsNode(`
type Has = { has(name: string): boolean };
function same(p: Has, q: Has) { return p === q; }
function anySame(p: Has, q: any) { return p === q; }
export function main(): i32
{
    const m = new Map<string, string>([['a', 'b']]);
    const v: any = m;
    const s = new Set<string>(['a']);
    const x: Has = s;
    const y: Has = s;
    console.log(same(m, m), same(m, new Map<string, string>()), anySame(m, m), anySame(m, v), x === y);
    const list: Has[] = [s, m];
    console.log(list.indexOf(m), list.includes(new Set<string>()));
    return 0 as i32;
}
`));

    it('shares its changes with the original, both ways', () => sameAsNode(`
interface Names { has(name: string): boolean; add(name: string): unknown; readonly size: number }
interface Numbers { length: number; push(x: number): number }
export function main(): i32
{
    const s = new Set<string>();
    const p: Names = s;
    p.add('k');
    console.log(s.has('k'), s.size, p.size);
    s.add('l');
    console.log(p.has('l'), p.size);
    s.delete('k');
    console.log(p.has('k'));
    const a = [1, 2];
    const q: Numbers = a;
    q.push(5);
    a.push(6);
    console.log(a.length, q.length, a[2] + 1);
    return 0 as i32;
}
`));

    it('can be cast or narrowed back', () => sameAsNode(`
type Has = { has(name: string): boolean };
function back(p: Has) { const m = p as Map<string, string>; return m.get('a'); }
function narrow(p: Has): string
{
    if (p instanceof Map)
        return 'map ' + p.size;
    if (p instanceof Set)
        return 'set ' + p.size;
    return 'other';
}
export function main(): i32
{
    console.log(back(new Map<string, string>([['a', 'b']])));
    console.log(narrow(new Map<string, string>()), narrow(new Set<string>(['q', 'r'])), narrow({ has(n: string): boolean { return true; } }));
    return 0 as i32;
}
`));

    it('takes and gives native objects through its methods', () => sameAsNode(`
interface Setter { set(k: string, v: number): Map<string, number> }
interface Getter { get(k: string): Map<string, number> | undefined }
interface Keyed { has(m: Map<string, number>): boolean }
export function main(): i32
{
    const setter: Setter = new Map<string, number>();
    console.log(setter.set('a', 1).size);
    const inner = new Map<string, number>([['x', 1]]);
    const getter: Getter = new Map<string, Map<string, number>>([['a', inner]]);
    console.log(getter.get('a')!.get('x'), getter.get('b') === undefined);
    const keyed: Keyed = new Set<Map<string, number>>([inner]);
    console.log(keyed.has(inner), keyed.has(new Map<string, number>()));
    return 0 as i32;
}
`));

    it('gives its methods as values, and prints as itself', () => sameAsNode(`
interface Text { length: number; toUpperCase(): string; slice(a: number, b: number): string; split(s: string): string[] }
interface Words { length: number; join(s: string): string; slice(a: number, b: number): string[] }
export function main(): i32
{
    const p: { has(name: string): boolean } = new Map<string, string>([['a', 'b']]);
    const method = p.has;
    console.log(typeof method, 'has' in p, 'nope' in p);
    console.log(p);
    const t: Text = 'abc';
    console.log(t.length, t.toUpperCase(), t.slice(1, 3), t.split('b')[1]);
    const w: Words = ['x', 'y', 'z'];
    console.log(w.length, w.join('-'), w.slice(1, 3)[0]);
    return 0 as i32;
}
`));

    it('comes through a choice, a default value and a function result', () => sameAsNode(`
type Has = { has(name: string): boolean };
function coalesced(p?: Has) { const q: Has = p ?? new Set<string>(['d']); return q.has('d'); }
function defaulted(p: Has = new Set<string>(['d'])) { return p.has('d'); }
const make = (): Has => new Set<string>(['a']);
export function main(): i32
{
    const m = new Map<string, string>([['a', 'b']]);
    const s = new Set<string>(['z']);
    const p: Has = m.size > 0 ? m : s;
    const q: Has = m.size > 5 ? m : s;
    console.log(p.has('a'), q.has('z'), coalesced(), coalesced(m), defaulted(), defaulted(m), make().has('a'));
    const all = new Map<string, Has>();
    all.set('m', m);
    console.log(all.get('m')!.has('a'), (m as Has).has('a'));
    return 0 as i32;
}
`));
});
