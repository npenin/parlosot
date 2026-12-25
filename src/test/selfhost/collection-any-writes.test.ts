import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** A typed `Map` or `Set` of more than a few entries keeps an index of its keys: a write through `any` has to keep it right. */
describe('a typed collection written through any', () =>
{
    it('still finds its entries, the new one too', () =>
    {
        assert.strictEqual(runProgram(`
function change(m: any): void { m.delete("k3"); m.set("new", 99); }
export function main(): i32
{
    const m = new Map<string, number>();
    for (let i = 0; i < 40; i++) m.set("k" + i, i);
    let sum = 0;
    for (let i = 0; i < 40; i++) sum = sum + m.get("k" + i)!;
    change(m);
    console.log(sum, m.get("k3"), m.get("k4"), m.get("k39"), m.get("new"), m.size);
    const s = new Set<number>();
    for (let i = 0; i < 40; i++) s.add(i);
    let n = 0;
    for (let i = 0; i < 40; i++) if (s.has(i)) n = n + 1;
    const a: any = s; a.delete(3); a.add(77);
    console.log(n, s.has(3), s.has(4), s.has(77), s.has(39), s.size);
    a.clear(); console.log(s.has(5), s.size);
    return 0 as i32;
}
`), '780 undefined 4 39 99 40\n40 false true true true 40\nfalse 0\n');
    });
});
