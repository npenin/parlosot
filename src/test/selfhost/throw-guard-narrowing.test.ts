import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a guard that throws, natively', () =>
{
    it('narrows what follows, as one that returns does', () =>
    {
        const out = runProgram(`type IR = { kind: 'ptr' | 'i32', to?: string };
type Cls = { kind: 'class', native: boolean };
type Native = { kind: 'native', native: IR };
function show(type: Cls | Native): void
{
    if (type.kind !== 'native')
        throw new Error('not native');
    console.log(type.native.kind, type.native.to);
}
export function main(): i32
{
    show({ kind: 'native', native: { kind: 'ptr', to: 's' } });
    try
    {
        show({ kind: 'class', native: true });
    }
    catch (error)
    {
        console.log((error as Error).message);
    }
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'ptr s\nnot native');
    });
});

describe('a guard comparing two values, natively', () =>
{
    it('does not take either for undefined', () =>
    {
        const out = runProgram(`class Scope { constructor(public name: string) { } }
const scopes = new Map<string, Scope>();
function exit(key: string, current: Scope): Scope
{
    scopes.set(key, current);
    if (scopes.get(key) !== current)
        throw new Error('not current');
    const exited = current;
    return exited;
}
function absent(value: string | undefined): string
{
    if (value === undefined)
        return 'undefined';
    if (undefined !== value)
        return value.toUpperCase();
    return 'never';
}
export function main(): i32
{
    console.log(exit('a', new Scope('root')).name);
    console.log(absent(undefined), absent('x'));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'root\nundefined X');
    });
});
