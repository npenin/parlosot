import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const holder = "class Holder<Item> { value: Item; constructor(value: Item) { this.value = value; } }";
const item = "class Item { size: number; constructor(size: number) { this.size = size; } twice(): number { return this.size * 2; } }";
const main = `
export function main(): i32
{
    const h = new Holder<string>('x');
    const i: Item = new Item(4);
    console.log(h.value, i.size + 1, i.twice());
    return 0 as i32;
}`;

describe('a type parameter named like something declared elsewhere', () =>
{
    it('leaves a class of that name declared after it alone', () =>
    {
        assert.equal(runProgram([holder, item, main].join('\n')), 'x 5 8\n');
    });

    it('leaves a class of that name declared before it alone', () =>
    {
        assert.equal(runProgram([item, holder, main].join('\n')), 'x 5 8\n');
    });

    it('leaves an imported class of that name alone', () =>
    {
        assert.equal(runProgram(["import { Item } from './item.js';", holder, main].join('\n'), { 'item.tsn': `export ${item}` }), 'x 5 8\n');
    });

    it('does not give its constraint to the parameter of another class', () =>
    {
        assert.equal(runProgram(`
interface Shape { size: number; }
class Box<T extends Shape> { item: T; constructor(item: T) { this.item = item; } }
class Holder<T> { value: T; constructor(value: T) { this.value = value; } }
export function main(): i32
{
    console.log(new Holder<number>(5).value);
    return 0 as i32;
}`), '5\n');
    });

    it('does not stand in for the parameters of the built-in array methods', () =>
    {
        assert.equal(runProgram(`
interface U { size: number; }
interface T { size: number; }
export function main(): i32
{
    const u: U = { size: 1 };
    const t: T = { size: 4 };
    const words = ['a', 'b'];
    console.log([2, 3].reduce((a, b) => a + b, 0), u.size, t.size, words.map(word => word + '!').join(''), words.pop());
    return 0 as i32;
}`), '5 1 4 a!b! b\n');
    });

    it('does not stand in for the parameter of `===` and `==` with an absent value', () =>
    {
        assert.equal(runProgram(`
interface T { size: number; }
function absent(a?: string, n?: number): string { return (undefined === a ? 'none' : a) + (null == n ? 0 : 1) + (undefined !== a ? 'y' : 'n'); }
export function main(): i32
{
    const t: T = { size: 4 };
    console.log(absent(), absent('x', 3), t.size);
    return 0 as i32;
}`), 'none0n x1y 4\n');
    });

    it('is held as its own class says, after a class that constrains one of the same name', () =>
    {
        assert.equal(runProgram(`
type Shape = { has(name: string): boolean };
class Own { has(name: string): boolean { return name === 'a'; } }
class Box<T extends Shape> { t: T; constructor(t: T) { this.t = t; } go(): boolean { return this.t.has('a'); } }
class Holder<T> { value: T; constructor(value: T) { this.value = value; } get(): T { return this.value; } }
export function main(): i32
{
    const set = new Holder<Set<string>>(new Set<string>(['a']));
    console.log(new Holder<number>(5).value, new Holder<string>('s').get(), set.value.has('a'), set.get().has('b'), new Box(new Own()).go());
    return 0 as i32;
}`), '5 s true false true\n');
    });
});
