/**
 * The instances of a native class share one table of methods, a global of the program; those made under another name of the class
 * (`WeakMap` is the runtime `Map`) share another one.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/shared-method-tables.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** the LLVM IR of a program */
function irOf(source: string): string
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-method-tables-'));
    try
    {
        fs.writeFileSync(path.join(dir, 'main.tsn'), source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.tsn', '-o', 'out.ll', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        assert.strictEqual(build.status, 0, build.stdout + build.stderr);
        return fs.readFileSync(path.join(dir, 'out.ll'), 'utf8');
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const collections = `
class K { n = 1; }
export function main(): i32
{
    const k = new K(); const m = new Map<K, number>(); const other = new Map<K, number>(); const w = new WeakMap<K, number>();
    const s = new Set<K>(); const u = new WeakSet<K>();
    m.set(k, 1); other.set(k, 2); w.set(k, 3); s.add(k); u.add(k);
    console.log(m.get(k), other.get(k), w.get(k), s.has(k), u.has(k), w.delete(k), w.has(k), m.has(k));
    return 0 as i32;
}`;

describe('shared method tables', () =>
{
    it('a program holds one table per name of a class, however many instances it makes', () =>
    {
        const ir = irOf(collections);
        const tables = [...ir.matchAll(/^@"?([\w$.]+)\.__methods([\w.]*)"? = /gm)].map(match => match[1]!.split('$')[0] + match[2]!);
        for (const name of ['Map', 'Map.WeakMap', 'Set', 'Set.WeakSet'])
            assert.strictEqual(tables.filter(table => table === name).length, 1, `${name} in ${tables.join(' ')}`);
        assert.ok(!ir.includes('__initvt'));
    });

    it('maps, sets and their weak forms work side by side', () =>
        assert.strictEqual(runProgram(collections).trimEnd(), '1 2 3 true true true false true'));

    it('two modules that use a weak map share its table', () =>
        assert.strictEqual(runProgram(`
import { K, note, read } from './notes.js';
export function main(): i32
{
    const k = new K(); const w = new WeakMap<K, number>();
    w.set(k, 5); note(k, 6);
    console.log(w.get(k), read(k));
    return 0 as i32;
}`, { 'notes.tsn': `
export class K { n = 1; }
const notes = new WeakMap<K, number>();
export function note(k: K, n: number): void { notes.set(k, n); }
export function read(k: K): number | undefined { return notes.get(k); }` }).trimEnd(), '5 6'));

    it('an instance has the methods of its own class, also in the constructor', () =>
        assert.strictEqual(runProgram(`
native class Shape { first: string; constructor() { this.first = this.name(); } name(): string { return "shape"; } twice(): string { return this.name() + this.name(); } }
native class Square extends Shape { name(): string { return "square"; } }
export function main(): i32
{
    const shapes: Shape[] = [new Shape(), new Square(), new Shape()];
    for (const shape of shapes) console.log(shape.first, shape.name(), shape.twice());
    return 0 as i32;
}`).trimEnd().split('\n').join('|'), 'shape shape shapeshape|square square squaresquare|shape shape shapeshape'));
});
