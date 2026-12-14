/**
 * Owning arrays (OwnershipExtension, stage 7d): a `T[]` of a destructible `T` owns its elements.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/ownership-arrays.test.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './selfhost/run-program.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const cli = path.resolve(here, '../cli.js');

let dir: string;
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-arrays-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const program = (body: string, declarations = '') => `import { puts } from 'std:libc';
owned native class Item
{
    n: i32;
    constructor(n: i32) { this.n = n; }
    public bump(): void { this.n = this.n + (1 as i32); }
    public drop(): void { console.log("drop", this.n); }
}
${declarations}
export owned function main(): i32
{
${body}
    return 0 as i32;
}
`;

const run = (body: string, declarations?: string) => runProgram(program(body, declarations)).trim().split('\n');

function rejects(body: string, message: RegExp, declarations?: string): void
{
    const input = path.join(dir, 'main.tsn');
    fs.writeFileSync(input, program(body, declarations));
    const result = spawnSync(process.execPath, [cli, input, '-o', path.join(dir, 'out.ll')], { encoding: 'utf8', cwd: repoRoot });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    assert.ok(result.status !== 0, 'expected a compile error');
    assert.match(output, message);
}

const item = (n: number) => `new Item(${n} as i32)`;

describe('owning arrays', () =>
{
    it('takes what a literal and push give it, and destroys it at scope end', () =>
    {
        assert.deepEqual(run(`    let a = ${item(1)};
    let xs: Item[] = [move a, ${item(2)}];
    xs.push(${item(3)});
    let b = ${item(4)};
    xs.push(move b);
    console.log(xs.length, xs[1].n);
    puts("end");`), ['4 2', 'end', 'drop 1', 'drop 2', 'drop 3', 'drop 4']);
    });

    it('is an owning array from its literal alone, and from a declared type when empty', () =>
    {
        assert.deepEqual(run(`    let xs = [${item(1)}];
    let ys: Item[] = [];
    ys.push(${item(2)});
    puts("end");`), ['end', 'drop 2', 'drop 1']);
    });

    it('destroys the element an assignment replaces, and the array a new one replaces', () =>
    {
        assert.deepEqual(run(`    let xs: Item[] = [${item(1)}];
    xs[0] = ${item(2)};
    puts("replaced");
    xs = [${item(3)}];
    puts("end");`), ['drop 1', 'replaced', 'drop 2', 'end', 'drop 3']);
    });

    it('moves as a whole: to a function, which destroys it, or lends to one', () =>
    {
        assert.deepEqual(run(`    let xs: Item[] = [${item(1)}];
    add(borrow xs);
    console.log(count(borrow readonly xs));
    consume(move xs);
    puts("end");`, `owned function add(xs: borrow Item[]): void { xs.push(${item(2)}); }
owned function count(xs: borrow readonly Item[]): i32 { return xs.length as i32; }
owned function consume(xs: Item[]): void { puts("consume"); }`), ['2', 'consume', 'drop 1', 'drop 2', 'end']);
    });

    it('comes back from a function', () =>
    {
        assert.deepEqual(run(`    let xs = make();
    puts("made");`, `owned function make(): Item[] { let xs: Item[] = []; xs.push(${item(7)}); return xs; }`), ['made', 'drop 7']);
    });

    it('lends an element, which keeps the array from changing while the loan lasts', () =>
    {
        assert.deepEqual(run(`    let xs: Item[] = [${item(1)}];
    let first = borrow readonly xs[0];
    console.log(first.n);
    puts("end");`), ['1', 'end', 'drop 1']);
        rejects(`    let xs: Item[] = [${item(1)}];\n    let v = borrow readonly xs[0];\n    xs.push(${item(2)});\n    console.log(v.n);`, /borrowed/);
        rejects(`    let xs: Item[] = [${item(1)}];\n    let v = borrow readonly xs[0];\n    xs[0] = ${item(2)};\n    console.log(v.n);`, /borrowed/);
    });

    it('lends each element to for-of, exclusively with `of borrow`', () =>
    {
        assert.deepEqual(run(`    let xs: Item[] = [${item(1)}, ${item(2)}];
    for (const x of borrow xs) x.bump();
    let sum = 0 as i32;
    for (const x of xs) sum = sum + x.n + (xs.length as i32);
    for (const x of xs) { if (x.n > (2 as i32)) break; console.log(look(borrow readonly x)); }
    console.log(sum, xs.at(1).n);
    puts("end");`, 'owned function look(x: borrow readonly Item): i32 { return x.n; }'), ['2', '9 3', 'end', 'drop 2', 'drop 3']);
    });

    it('keeps an iterated array unchanged, and its elements where they are', () =>
    {
        const xs = `    let xs: Item[] = [${item(1)}];\n`;
        rejects(`${xs}    for (const x of xs) xs.push(${item(2)});`, /while it is iterated over/);
        rejects(`${xs}    for (const x of xs) { xs[0] = ${item(2)}; break; }`, /while it is iterated over/);
        rejects(`${xs}    for (const x of xs) { let ys = move xs; }`, /while it is iterated over|moved/);
        rejects(`${xs}    for (const x of xs) x.bump();`, /readonly/);
        rejects(`${xs}    for (const x of xs) { let y = move x; }`, /Cannot move out of a borrow/);
        rejects(`${xs}    let ys: Item[] = [];\n    for (const x of xs) ys.push(x);`, /Cannot move out of a borrow/);
        rejects(`${xs}    let v = borrow readonly xs.at(0);\n    xs.push(${item(2)});\n    console.log(v.n);`, /borrowed/);
    });

    it('hands out what pop, shift and splice remove, and takes what unshift and splice are given', () =>
    {
        assert.deepEqual(run(`    let xs: Item[] = [${item(1)}, ${item(2)}, ${item(3)}, ${item(4)}];
    xs.unshift(${item(0)});
    let last = xs.pop();
    let first = xs.shift();
    let out = xs.splice(1, 1, ${item(9)});
    console.log(last.n, first.n, out.length, out[0].n, xs.length, xs[1].n);
    puts("end");`), ['4 0 1 2 3 9', 'end', 'drop 2', 'drop 0', 'drop 4', 'drop 1', 'drop 9', 'drop 3']);
    });

    it('reverses in place', () =>
    {
        assert.deepEqual(run(`    let xs: Item[] = [${item(1)}, ${item(2)}];
    xs.reverse();
    console.log(xs[0].n, xs[1].n);
    puts("end");`), ['2 1', 'end', 'drop 2', 'drop 1']);
    });

    it('clones an array element by element', () =>
    {
        const leaf = `owned native class Leaf { n: i32; constructor(n: i32) { this.n = n; } }
owned native class Pair { a: Leaf; constructor() { this.a = new Leaf(5 as i32); } }`;
        assert.deepEqual(run(`    let xs: Pair[] = [new Pair(), new Pair()];
    let ys = clone xs;
    xs[0] = new Pair();
    console.log(ys.length, ys[0].a.n);
    ys.push(new Pair());
    console.log(xs.length, ys.length);`, leaf), ['2 5', '2 3']);
        rejects(`    let xs: Item[] = [${item(1)}];\n    let ys = clone xs;`, /Cannot clone/);
    });

    it('does not let a removed element go unowned, or the array change under a borrow', () =>
    {
        const xs = `    let xs: Item[] = [${item(1)}];\n`;
        rejects(`${xs}    xs.pop();`, /bind this one to a local/);
        rejects(`${xs}    let v = borrow readonly xs[0];\n    let p = xs.pop();\n    console.log(v.n);`, /borrowed/);
        rejects(`${xs}    let a = ${item(2)};\n    xs.splice(0, 0, a);\n    console.log(a.n);`, /moved|bind/);
        rejects(`${xs}    let view = borrow readonly xs;\n    view.reverse();`, /readonly/);
    });

    const box = `owned native class Box
{
    items: Item[];
    constructor() { this.items = []; }
    public add(n: i32): void { this.items.push(new Item(n)); }
    public total(): i32 { let sum = 0 as i32; for (const x of this.items) sum = sum + x.n; return sum; }
}`;

    it('is an owned field, destroyed with its holder', () =>
    {
        assert.deepEqual(run(`    let b = new Box();
    b.add(1 as i32);
    b.add(2 as i32);
    b.items[0] = ${item(5)};
    console.log(b.total(), b.items.length);
    b.items = [${item(7)}];
    puts("end");`, box), ['drop 1', '7 2', 'drop 5', 'drop 2', 'end', 'drop 7']);
        rejects(`    let b = new Box();\n    let xs = b.items;`, /cannot be taken out/, box);
        rejects(`    let b = new Box();\n    b.add(1 as i32);\n    for (const x of b.items) b.add(2 as i32);`, /while it is iterated over/, box);
        rejects(`    let b = new Box();\n    let v = borrow readonly b.items;\n    b.add(1 as i32);\n    console.log(v.length);`, /borrowed/, box);
    });

    it('holds a tree of its own class', () =>
    {
        assert.deepEqual(run(`    let root = new Tree(1 as i32);
    let child = new Tree(2 as i32);
    child.children.push(new Tree(3 as i32));
    root.children.push(move child);
    let copy = clone root;
    console.log(copy.children[0].children[0].n);
    puts("end");`, `owned native class Tree
{
    n: i32;
    children: Tree[];
    constructor(n: i32) { this.n = n; this.children = []; }
    public drop(): void { console.log("tree", this.n); }
    public clone(): Tree { let t = new Tree(this.n); for (const c of this.children) t.children.push(clone c); return t; }
}`), ['3', 'end', 'tree 1', 'tree 2', 'tree 3', 'tree 1', 'tree 2', 'tree 3']);
    });

    it('works across modules', () =>
    {
        const library = `export owned native class Job
{
    n: i32;
    constructor(n: i32) { this.n = n; }
    public drop(): void { console.log("job", this.n); }
}
export owned native class Queue { jobs: Job[]; constructor() { this.jobs = []; } }
export owned function make(): Job[] { let jobs: Job[] = [new Job(1 as i32)]; return jobs; }
`;
        const source = `import { Job, Queue, make } from './lib.js';
export owned function main(): i32
{
    let jobs = make();
    jobs.push(new Job(2 as i32));
    let q = new Queue();
    q.jobs.push(new Job(3 as i32));
    let mine: Job[] = [new Job(4 as i32)];
    for (const job of jobs) console.log(job.n + mine[0].n);
    return 0 as i32;
}
`;
        assert.deepEqual(runProgram(source, { 'lib.tsn': library }).trim().split('\n'), ['5', '6', 'job 4', 'job 3', 'job 1', 'job 2']);
    });

    const two = `    let xs: Item[] = [${item(2)}, ${item(1)}, ${item(3)}];
    let one: i32 = 1;
`;
    const callbacks = `owned function show(p: borrow readonly Item): void { console.log("show", p.n); }
owned function eat(p: Item): void { }`;

    it('lends the elements to callbacks, which only borrow them', () =>
    {
        assert.deepEqual(run(`${two}    xs.forEach(show);
    console.log(xs.some(p => p.n === 3), xs.every(p => p.n > one), xs.findIndex(p => p.n === one));
    let s = borrow readonly xs[1];
    console.log(xs.indexOf(s), xs.includes(s), xs.reduce((a, p) => a + p.n, 0 as i32), xs.map(p => p.n).join());
    let f = xs.find(p => p.n === 3);
    if (f) console.log(f.n);
    let some = xs.filter(p => p.n > one);
    for (const p of some) console.log(p.n);
    xs.forEach((p: borrow Item) => { p.n = p.n + (10 as i32); });
    xs.sort((a, b) => a.n < b.n ? 0 - 1 : 1);
    console.log(xs[0].n, xs[2].n);
    puts("end");`, callbacks), ['show 2', 'show 1', 'show 3', 'true false 1', '1 true 6 2,1,3', '3', '2', '3', '11 13', 'end', 'drop 11', 'drop 12', 'drop 13']);
    });

    it('owns what `map`, `flatMap` and `reduce` make, and destroys what a callback keeps to itself', () =>
    {
        assert.deepEqual(run(`${two}    let made = xs.map(p => new Item(p.n + (20 as i32)));
    let flat = made.flatMap(p => { let r: Item[] = [new Item(p.n + (20 as i32))]; return r; });
    let best = flat.reduce((a, p) => new Item(a.n + p.n), ${item(0)});
    xs.forEach(p => { let t = new Item(p.n + (30 as i32)); });
    console.log(best.n);
    puts("end");`), ['drop 0', 'drop 42', 'drop 83', 'drop 32', 'drop 31', 'drop 33', '126', 'end', 'drop 126', 'drop 42', 'drop 41', 'drop 43', 'drop 22', 'drop 21', 'drop 23', 'drop 2', 'drop 1', 'drop 3']);
    });

    it('refuses a callback that would keep an element, or take something from outside', () =>
    {
        const refused = (body: string, error: RegExp) => rejects(two + body, error, callbacks);
        refused('    let keep: Item[] = [];\n    xs.forEach(p => keep.push(p));', /cannot capture 'keep'/);
        refused('    let ys = xs.map(p => p);', /needs a 'borrow' return type/);
        refused('    xs.forEach(p => xs.push(new Item(one)));', /cannot capture 'xs'/);
        refused('    xs.forEach(eat);', /can only borrow it/);
        refused('    xs.forEach(async p => p.n);', /cannot be kept/);
        refused('    let f = (p: borrow readonly Item) => { };\n    xs.forEach(f);', /'owned' function/);
        refused('    xs.forEach(p => p.bump());', /readonly/);
        refused('    let v = borrow readonly xs;\n    v.forEach((p: borrow Item) => p.bump());', /readonly/);
        refused('    let ys = xs.filter(p => true);\n    ys.push(new Item(one));', /readonly/);
        refused('    let ys = xs.filter(p => true);\n    xs.push(new Item(one));\n    console.log(ys.length);', /borrowed/);
        refused('    let f = xs.find(p => true);\n    xs.reverse();\n    console.log(f.n);', /borrowed/);
        refused('    let s = borrow readonly xs[0];\n    xs.sort((a, b) => a.n - b.n);\n    console.log(s.n);', /borrowed/);
        refused('    xs.map(p => new Item(p.n));', /bind this one to a local/);
        rejects(`    let n = 0;`, /./, 'owned function all(xs: borrow readonly Item[]): Item[] { return xs.filter(p => true); }');
    });

    it('refuses what would leave a second owner, or none', () =>
    {
        const xs = `    let xs: Item[] = [${item(1)}];\n`;
        rejects(`${xs}    let ys = move xs;\n    console.log(xs.length);`, /moved/);
        rejects(`    let a = ${item(1)};\n    let xs: Item[] = [move a];\n    console.log(a.n);`, /moved/);
        rejects(`    let a = ${item(1)};\n${xs}    xs.push(a);\n    console.log(a.n);`, /moved/);
        rejects(`${xs}    let a = xs[0];`, /cannot be taken out/);
        rejects(`${xs}    let ys = [...xs];`, /exactly one owner/);
        rejects(`${xs}    let ys = xs.slice();`, /exactly one owner/);
        rejects(`${xs}    xs.length = 0;`, /cannot be set/);
        rejects(`${xs}    xs[xs.length - 1] = ${item(2)};`, /with a number or a variable/);
        rejects(`${xs}    let view = borrow readonly xs;\n    view.push(${item(2)});`, /readonly/);
    });
});
