import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// `Kind<number>` with `type Kind<K> = Obj<K> | Other<K>`, narrowed by its `kind`, is an `Obj<number>`: its fields have `number` for `K`.
// The alias's arguments were dropped (the field read had the open `K`, and a `Map<string, K>` read through it crashed). Found while
// writing a test for `for` condition narrowing; written without type parameters, the same programs worked.
describe('a member narrowed out of an applied generic alias', () =>
{
    it('reads a value and a Map field with the alias arguments in place', () =>
    {
        const out = runProgram(`
interface Obj<K> { kind: 'object'; value: K; properties: Map<string, K> }
interface Other<K> { kind: 'other' }
type Kind<K> = Obj<K> | Other<K>;

function look(current: Kind<number>): string
{
    if (current.kind !== 'object')
        return 'none';
    const found = current.properties.get('a');
    return 'found ' + found + ' ' + (current.value + 1);
}
export function main(): i32
{
    const props = new Map<string, number>();
    props.set('a', 1);
    console.log(look({ kind: 'object', value: 2, properties: props }), look({ kind: 'other' }));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'found 1 3 none');
    });

    it('reads through a field of a narrowed member, in a for loop over a chain', () =>
    {
        const out = runProgram(`
interface Obj<K> { kind: 'object'; properties: Map<string, K> }
interface Prim<K> { kind: 'primitive'; name: string }
interface Cls<K> { kind: 'class'; name: string; instanceType: Kind<K>; superClass?: Kind<K> }
type Kind<K> = Obj<K> | Prim<K> | Cls<K>;

function look(start: Kind<number>, member: string): string
{
    for (let current: Kind<number> | undefined = start; current?.kind === 'class'; current = current.superClass)
    {
        const found = current.instanceType.kind === 'object' ? current.instanceType.properties.get(member) : undefined;
        if (found !== undefined)
            return current.name + '.' + member + '=' + found;
    }
    return 'none';
}
export function main(): i32
{
    const props = new Map<string, number>();
    props.set('a', 1);
    const base: Kind<number> = { kind: 'class', name: 'Base', instanceType: { kind: 'object', properties: props } };
    const derived: Kind<number> = { kind: 'class', name: 'Derived', instanceType: { kind: 'primitive', name: 'x' }, superClass: base };
    console.log(look(derived, 'a'), look(derived, 'z'));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'Base.a=1 none');
    });
});
