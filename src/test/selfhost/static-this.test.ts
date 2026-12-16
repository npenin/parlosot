import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('`this` in a static member', () =>
{
    it('is the class that declares the member', () =>
    {
        const out = runProgram(`
class Counter {
    static count: number = 0;
    static start: number = 5;
    static total: number = this.start + 1;
    static add(): void { this.count++; }
    static twice(): number {
        this.add();
        const again = () => this.add();
        again();
        return this.count;
    }
    static get size(): number { return this.count + this.total; }
    static make(): Counter { return new this(); }
}
export function main(): i32
{
    console.log(Counter.twice(), Counter.size, Counter.make() instanceof Counter);
    return 0 as i32;
}
`);
        assert.equal(out, '2 8 true\n');
    });

    // `this` stays the declaring class where JavaScript gives the subclass. It cannot be observed yet: calling an inherited
    // static through a subclass does not link, with or without `this`. When it does, this test fails: decide what `this` is then.
    it('cannot yet be seen through a subclass, whose inherited statics do not link', () =>
    {
        assert.throws(() => runProgram(`
class Base {
    static label(): string { return "Base"; }
    static describe(): string { return this.label(); }
}
class Derived extends Base {
    static label(): string { return "Derived"; }
}
export function main(): i32
{
    console.log(Derived.describe());
    return 0 as i32;
}
`), /Command failed/);
    });
});
