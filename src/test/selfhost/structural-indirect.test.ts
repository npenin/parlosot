import { describe, it } from 'node:test';
import assert from 'node:assert';
import { compileAll } from './compile-all.js';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

/** four lines: the conversion is on the sixth, after `run` opens on the fifth */
const declarations = `type Shape = { has(name: string): boolean };
class Own { has(name: string): boolean { return name === 'a'; } }
function sets(): Set<string>[] { return [new Set<string>(['a'])]; }
function make(): Set<string> { return new Set<string>(['a']); }`;

/** what comes before `run`, and the line that converts */
const refused: [string, string, string][] = [
    ['an array of sets in a variable', '', 'const t: Shape[] = sets();'],
    ['an array of sets as an argument', 'function f(t: Shape[]): void {}', 'f(sets());'],
    ['an array of sets as an optional argument', 'function f(t?: Shape[]): void {}', 'f(sets());'],
    ['an array of sets assigned', '', 'let t: Shape[] = []; t = sets();'],
    ['an array of sets cast', '', 'const t = sets() as Shape[];'],
    ['an array of sets in a property', '', 'const t: { list: Shape[] } = { list: sets() };'],
    ['a branch of a ternary', '', 'const s = sets(); const t: Shape[] = s.length ? s : [];'],
    ['elements spread into a literal', '', 'const t: Shape[] = [...sets()];'],
    ['elements spread into a rest parameter', 'function f(...t: Shape[]): void {}', 'f(...sets());'],
    ['an array of sets pushed onto an array of arrays', '', 'const all: Shape[][] = []; all.push(sets());'],
    ['the values of a map', '', "const m = new Map<string, Set<string>>(); const t: Map<string, Shape> = m;"],
    ['the result of a function', 'function f(g: () => Shape): void {}', 'f(make);'],
    ['the result of a lambda', 'function f(g: () => Shape): void {}', 'f(() => new Set<string>());'],
    ['the result of a method', 'class Maker { make(): Set<string> { return make(); } } function f(m: { make(): Shape }): void {}', 'f(new Maker());'],
    ['the parameter of a callback', 'function each(cb: (s: Set<string>) => void): void {} function show(s: Shape): void {}', 'each(show);'],
    ['the entries of an iterable', 'function f(t: Iterable<Shape>): void {}', 'f(new Set<Set<string>>(sets()));'],
    ['an element of a tuple', '', "const t: [string, Set<string>] = ['k', make()]; const u: [string, Shape] = t;"],
    ['an array in a generic class', 'class Holder<T> { list: T[] = []; } function f(h: Holder<Shape>): void {}', 'const h = new Holder<Set<string>>(); f(h);'],
    ['a constrained type parameter', 'function f<T extends Shape>(t: T): void {}', 'f(make());'],
    ['a constrained type parameter, given', 'function f<T extends Shape>(t: T): void {}', 'f<Set<string>>(make());'],
    ['a constrained type parameter with the name of a type', 'type T = Set<string>; function f<T extends Shape>(t: T): void {}', 'const s: T = make(); f(s);'],
    ['an array of a constrained type parameter', 'function f<T extends Shape>(t: T[]): void {}', 'f(sets());'],
    ['a literal of a constrained type parameter', 'function f<T extends Shape>(t: T[]): void {}', 'f([make()]);'],
    ['a constrained method', 'class U { f<T extends Shape>(t: T): void {} }', 'const u = new U(); u.f(make());'],
    ['a constrained class', 'class Box<T extends Shape> { constructor(public t: T) {} }', 'const b = new Box(make());'],
    ['a constrained class, given', 'class Box<T extends Shape> { t?: T; put(t: T): void { this.t = t; } }', 'const b = new Box<Set<string>>();'],
];

const program = (before: string, body: string) => `${declarations}\nfunction run(): void {\n${body}\n}\n${before}\nexport function main(): i32 { run(); return 0 as i32; }`;

describe('a native value where nothing converts it to the object type', () =>
{
    it('is refused, with the place of the conversion and what to do', () =>
    {
        const logs = compileAll(refused.map(([, before, body]) => program(before, body)));
        refused.forEach(([name], index) =>
        {
            assert.match(logs[index]!, /'(Set<\w+>|T)' cannot stand for .* Convert them one by one/, name);
            assert.match(logs[index]!, /program\d+\.tsn:6:\d+/, name);
            assert.doesNotMatch(logs[index]!, /Compilation successful/, name);
        });
    });

    it('is accepted where it is converted, or is an object already', () =>
    {
        const source = `${declarations}
function show(list: Shape[]): void { console.log(list[0]!.has('a')); }
function same(list: Set<string>[]): void { console.log(list[0]!.has('a')); }
function first<T>(list: T[]): T { return list[0]!; }
function constrained<T extends Shape>(t: T): void { console.log(t.has('a')); }
class Box<B extends Shape> { t: B; constructor(t: B) { this.t = t; } go(): void { console.log(this.t.has('a')); } }
function property(held: { s: Shape }): void { console.log(held.s.has('a')); }
function result(give: () => Shape): void { console.log(give().has('a')); }
class Holder<T> { value: T; constructor(value: T) { this.value = value; } get(): T { return this.value; } }
function holder(h: Holder<Shape>): void { console.log(h.value.has('a'), h.get().has('a')); }
async function later(): Promise<Set<string>> { return make(); }
async function wait(p: Promise<Shape>): Promise<void> { console.log((await p).has('a')); }
function indexed(own: unknown): void { constrained(own as Parameters<typeof constrained>[0]); }
interface T { n: number }
interface U { k: string }
function named(numbers: number[]): void { console.log(numbers.map(n => n + 1).length, numbers.includes(1)); }
function dynamic(list: any): void { console.log(list[0].has('a')); }
export function main(): i32
{
    show([new Own()]);
    show([make()]);
    show(sets().map((s): Shape => s));
    const all: Shape[][] = [];
    const owns: Own[] = [new Own()];
    all.push(owns);
    all.push([make()]);
    console.log(all.length, all[0]![0]!.has('a'), all[1]![0]!.has('a'));
    same(sets());
    console.log(first(sets()).has('a'));
    constrained(new Own());
    const box = new Box(new Own());
    box.go();
    const held: { s: Set<string> } = { s: make() };
    property(held);
    result((): Shape => make());
    dynamic(sets());
    indexed(new Own());
    named([1, 2]);
    const h = new Holder<Set<string>>(make());
    holder(h);
    const p: Promise<Set<string>> = later();
    wait(p);
    return 0 as i32;
}
`;
        assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
    });
});
