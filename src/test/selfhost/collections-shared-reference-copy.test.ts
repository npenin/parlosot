import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// Generics design (JSVALUE_REFACTOR_PLAN.md): a collection has one copy for every reference type (strings, objects, arrays),
// whose call sites box and unbox; each value type (`number`, `boolean`, native integers) has a copy of its own.
describe('`Set` / `Map` with reference type arguments share one copy', () =>
{
    it('keeps the types of the keys and values, also through chained calls', () =>
    {
        const out = runProgram(`
class Foo { x: number = 1; }
class Bar { y: number = 2; }
export function main(): i32
{
    const names = new Set<string>();
    names.add('a' + 'b').add('c');
    const foos = new Set<Foo>();
    foos.add(new Foo());
    const bars = new Set<Bar>();
    bars.add(new Bar()).add(new Bar());
    const numbers = new Set<number>();
    numbers.add(1.5).add(2);
    console.log(names.has('ab'), names.size, foos.size, bars.size, numbers.has(1.5));
    const prices = new Map<string, number>();
    prices.set('x', 1).set('y', -2.5);
    const owners = new Map<string, Foo>();
    owners.set('f', new Foo());
    const flags = new Map<number, boolean>();
    flags.set(1, true).set(2, false);
    console.log(prices.get('y'), owners.get('f')?.x, flags.get(1), flags.get(2), names, prices);
    for (const name of names.values()) console.log(name.length);
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), [
            'true 2 1 2 true',
            "-2.5 1 true false Set(2) { 'ab', 'c' } Map(2) { 'x' => 1, 'y' => -2.5 }",
            '2', '1',
        ].join('\n'));
    });
});
