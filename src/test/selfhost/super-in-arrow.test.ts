/**
 * `super.m()` in an arrow function is a use of the enclosing `this`, which the arrow must capture even when it does not write `this`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/super-in-arrow.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('super in an arrow function', () =>
{
    it('is the enclosing object: alone, in nested arrows, beside this, handed on, in a constructor', () => assert.deepStrictEqual(runProgram(`
class A { base = 1; name(n: number): string { return "A" + (this.base + n); } }
class B extends A
{
    made: string;
    constructor() { super(); const early = (): string => super.name(0); this.made = early(); }
    name(n: number): string { const later = (): string => super.name(n); return "B" + later(); }
    deep(): string { const f = (): string => { const g = (): string => super.name(5); return g(); }; return f(); }
    both(): string { const f = (): string => this.base + super.name(6); return f(); }
    handed(): string { return [1, 2].map(n => super.name(n)).join(); }
}
export function main(): i32
{
    const b = new B(); b.base = 10;
    console.log(b.made, b.name(2), b.deep(), b.both(), b.handed());
    return 0 as i32;
}
`).trimEnd(), 'A1 BA12 A15 10A16 A11,A12'));
});
