/**
 * A method of a class read through an `any` and run with `call`, `apply` or `bind`: its `this` is the receiver it is given.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-method-receiver.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a class method called with call, apply or bind through an any', () =>
{
    it('sees the receiver as this', () =>
    {
        const out = runProgram(`
function id(x: any): any { return x; }
class Range
{
    constructor(public n: number) { }
    boxed(): any { return { a: this.n }; }
    typed() { return { a: this.n }; }
    self(): Range { return this; }
    plus(a: number, b: number): number { return this.n + a + b; }
    fixed(): string { return "fixed"; }
}
export function main(): i32
{
    const r: any = id(new Range(2)), other: any = id(new Range(5));
    const boxed: any = r.boxed; const x: any = boxed.call(r); console.log(x.a);
    const typed: any = r.typed; const y: any = typed.call(other); console.log(y.a);
    const self: any = r.self; const z: any = self.call(other); console.log(z.n);
    const plus: any = r.plus; console.log(plus.call(r, 10, 20), plus.apply(other, [1, 2]));
    const held: any = plus.bind(other, 100); console.log(held(1), plus.call(r, 0, 0));
    const fixed: any = r.fixed; console.log(fixed.call(undefined));
    return 0 as i32;
}
`);
        assert.deepStrictEqual(out.trim().split('\n'), ['2', '5', '5', '32 8', '106 2', 'fixed']);
    });
});
