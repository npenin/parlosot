import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const box = `
import { use } from './use.js';
export class Box<Elem>
{
    v: Elem;
    constructor(v: Elem) { this.v = v; }
    put(item: Elem): Elem { this.v = item; return this.v; }
}
export function start(): string { return use(); }`;
const use = `
import { Box } from './box.js';
export function use(): string
{
    const n = new Box<number>(1);
    const s = new Box<string>("a");
    const b = new Box<boolean>(false);
    const o = new Box<number[]>([1]);
    const r = "" + n.put(5) + " " + s.put("text") + " " + b.put(true) + " " + o.put([7, 8]).length;
    return r + " " + n.v + " " + s.v + " " + b.v;
}`;
const run = (imported: string, from: string): string => runProgram(`
import { ${imported} } from './${from}.js';
export function main(): i32
{
    console.log(${imported}());
    return 0 as i32;
}`, { 'box.tsn': box, 'use.tsn': use });

describe('a generic class used by a module it imports', () =>
{
    it('reached first', () =>
    {
        assert.equal(run('start', 'box'), '5 text true 2 5 text true\n');
    });

    it('reached through the module that uses it', () =>
    {
        assert.equal(run('use', 'use'), '5 text true 2 5 text true\n');
    });
});
