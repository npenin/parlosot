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
        rejects(`    let n = 0;`, /field cannot hold/, 'owned native class Box { items: Item[]; constructor() { this.items = []; } }');
        rejects(`${xs}    xs[xs.length - 1] = ${item(2)};`, /with a number or a variable/);
        rejects(`${xs}    let view = borrow readonly xs;\n    view.push(${item(2)});`, /readonly/);
    });
});
