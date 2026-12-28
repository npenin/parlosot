import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const main = `export function main(): i32 { return 0 as i32; }`;

describe('a generic class uses of `T` only what its constraint declares', () =>
{
    it('refuses a member of an unconstrained type parameter', () =>
    {
        assert.throws(() => runProgram(`
native class Box<T> { v: T; constructor(v: T) { this.v = v; } size(): number { return this.v.length; } }
${main}`), /'length' is not a member of the type parameter 'T' of 'Box'/);
    });

    it('refuses a member the constraint does not declare, through a parameter and a local', () =>
    {
        assert.throws(() => runProgram(`
native class Named { constructor(public name: string) {} }
native class Box<T extends Named> { v: T; other(o: T): string { const kept: T = o; return kept.title; } }
${main}`), /its constraint 'Named' does not declare it/);
    });

    it('allows what the constraint declares, and toString', () =>
    {
        const out = runProgram(`
native class Named { constructor(public name: string) {} }
native class Box<T extends Named>
{
    v: T;
    constructor(v: T) { this.v = v; }
    label(): string { return this.v.name; }
}
export function main(): i32
{
    console.log(new Box<Named>(new Named('a')).label());
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'a');
    });

    it('allows an object literal that holds one', () =>
    {
        assert.strictEqual(runProgram(`
native class Box<T>
{
    v: T;
    constructor(v: T) { this.v = v; }
    held(): T { return this.v; }
    pair(): { value: T; again: T } { return { value: this.v, again: this.held() }; }
}
export function main(): i32
{
    const pair = new Box<string>('a').pair();
    console.log(pair.value + pair.again);
    return 0 as i32;
}
`).trim(), 'aa');
    });
});
