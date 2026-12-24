import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const shape = 'type Has = { has(name: string): boolean };';
const values = `const s = new Set<string>(['z']);
    const m = new Map<string, number>([['z', 1]]);`;

function sameAsNode(source: string): void
{
    assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
}

/** the values are held in variables here: nothing at the place itself says that they are native objects */
describe('a variable holding a native value, stored where an object type is declared', () =>
{
    it('by an assignment to a variable, a member, an element, an accessor', () => sameAsNode(`${shape}
class H
{
    p: Has;
    q: Has | undefined;
    constructor(p: Has) { this.p = p; }
    swap(x: Set<string>): boolean { this.p = x; this.q = x; return this.p.has('z') && this.q!.has('z'); }
    get g(): Has { return this.p; }
    set g(x: Has) { this.p = x; }
}
export function main(): i32
{
    ${values}
    let p: Has | undefined;
    p = s;
    console.log(p.has('z'));
    let d: Has | undefined;
    d ??= s;
    console.log(d.has('z'));
    const text = 'xz';
    let l: { length: number } | undefined;
    l = text;
    console.log(l.length);
    const numbers = [1, 2, 3];
    l = numbers;
    console.log(l.length);
    const h = new H(m);
    console.log(h.p.has('z'), h.swap(s));
    h.p = m;
    h.g = s;
    console.log(h.p.has('z'), h.g.has('z'));
    const list: Has[] = [s, m];
    list[0] = m;
    console.log(list[0]!.has('z'), list[1]!.has('z'));
    const record: Record<string, Has> = { a: s };
    record['b'] = m;
    console.log(record['a']!.has('z'), record['b']!.has('z'));
    return 0 as i32;
}
`));

    it('by an operand of a choice', () => sameAsNode(`${shape}
function either(d: Set<string>, p?: Map<string, number>): boolean { const q: Has = p ?? d; const r: Has = p || d; return q.has('z') && r.has('z'); }
function pick(b: boolean, x: Set<string>, y: Map<string, number>): Has { return b ? x : y; }
export function main(): i32
{
    ${values}
    const p: Has = (m.size > 0 && s) || m;
    const q: Has | undefined = m.size > 5 ? undefined : m;
    console.log(p.has('z'), q!.has('z'), either(s), either(s, m), pick(true, s, m).has('z'), pick(false, s, m).has('z'));
    return 0 as i32;
}
`));

    it('in a tuple, a map, a set, a generic class', () => sameAsNode(`${shape}
class Box<T> { v: T; constructor(v: T) { this.v = v; } get(): T { return this.v; } }
export function main(): i32
{
    ${values}
    const pair: [Has, number] = [s, 1];
    console.log(pair[0].has('z'), pair[1]);
    const byName = new Map<string, Has>([['k', s]]);
    byName.set('j', m);
    console.log(byName.get('k')!.has('z'), byName.get('j')!.has('z'));
    const placed: Map<string, Has> = new Map([['k', s]]);
    console.log(placed.get('k')!.has('z'));
    const all = new Set<Has>([s, m]);
    for (const one of all)
        console.log(one.has('z'));
    console.log(all.has(s), all.has(new Set<string>()));
    const box = new Box<Has>(s);
    console.log(box.v.has('z'), box.get().has('z'));
    box.v = m;
    console.log(box.v.has('z'));
    return 0 as i32;
}
`));

    it('through a rest parameter, a pattern, a generator, a promise, an intersection', () => sameAsNode(`${shape}
function rest(...all: Has[]): number { let n = 0; for (const x of all) if (x.has('z')) n++; return n; }
function pattern({ p }: { p: Has }): boolean { return p.has('z'); }
function* each(x: Set<string>): Generator<Has> { yield x; }
async function later(x: Set<string>): Promise<Has> { return x; }
export function main(): i32
{
    ${values}
    console.log(rest(s, m), pattern({ p: s }));
    for (const one of each(s))
        console.log(one.has('z'));
    const sized: Has & { readonly size: number } = m;
    console.log(sized.has('z'), sized.size);
    later(s).then(x => console.log(x.has('z')));
    return 0 as i32;
}
`));

    it('leaves plain values of the same places alone', () => sameAsNode(`
class P { a: number; constructor(a: number) { this.a = a; } }
export function main(): i32
{
    const typed = new Map<string, P>([['k', new P(4)]]);
    const texts = new Map<string, string>([['a', 'b']]);
    const shapes = new Map<string, { a: number }>([['l', { a: 2 }], ['p', new P(3)]]);
    console.log(typed.get('k')!.a, texts.get('a'), shapes.get('l')!.a, shapes.get('p')!.a);
    const p: { a: number } | undefined = typed.get('q') || shapes.get('p');
    console.log(p!.a);
    return 0 as i32;
}
`));
});
