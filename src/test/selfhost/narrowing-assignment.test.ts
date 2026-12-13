import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';

describe('narrowing, assignment and the types of containers', () =>
{
    it('gives a variable its declared type back once it is assigned', () =>
    {
        assert.strictEqual(runProgram(`
function read(n: number): string | undefined { return n > 0 ? "x" : undefined; }
export function main(): i32
{
    let key: string | undefined = read(0);
    if (key === undefined)
    {
        key = read(1);
        if (key === undefined)
            console.log("still");
    }
    console.log(key);
    return 0 as i32;
}
`), 'x\n');
    });

    it('types a map built from pairs written with as const', () =>
    {
        assert.strictEqual(runProgram(`
function names(n: string): Set<string> { const s = new Set<string>(); s.add(n); return s; }
export function main(): i32
{
    const local: string[] = ["a", "b"];
    const uses = new Map(local.map(entry => [entry, names(entry)] as const));
    for (const name of local)
        for (const used of uses.get(name)!)
            console.log(used);
    return 0 as i32;
}
`), 'a\nb\n');
    });

    it('keeps the element type of an array spread next to elements of the same type', () =>
    {
        assert.strictEqual(runProgram(`
function make(n: string): Set<string> { const s = new Set<string>(); s.add(n); return s; }
function all(outer: Set<string>[]): void
{
    const own = make("b");
    const scopes = [...outer, own];
    for (const names of scopes)
        for (const name of names)
            console.log(name);
}
export function main(): i32
{
    all([make("a")]);
    return 0 as i32;
}
`), 'a\nb\n');
    });

    it('types an empty array declared as `typeof` a property', () =>
    {
        assert.strictEqual(runProgram(`
interface Declaration { properties?: { name: string }[] }
function count(declaration: Declaration): void
{
    const deferred: typeof declaration.properties = [];
    const run = (name: string) => deferred!.push({ name });
    run("a");
    console.log(deferred!.length);
}
export function main(): i32
{
    count({});
    return 0 as i32;
}
`), '1\n');
    });

    it('types a parameter declared as `typeof xs[number]`', () =>
    {
        assert.strictEqual(runProgram(`
interface Declaration { properties: { name: string }[] }
function count(declaration: Declaration): void
{
    const later: typeof declaration.properties = [];
    const show = (prop: typeof declaration.properties[number]) =>
    {
        console.log(prop.name);
        later.push(prop);
    };
    for (const prop of declaration.properties)
        show(prop);
    console.log(later.length);
}
export function main(): i32
{
    count({ properties: [{ name: "a" }] });
    return 0 as i32;
}
`), 'a\n1\n');
    });
});
