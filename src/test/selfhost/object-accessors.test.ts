import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// `{ get x() {}, set x(v) {} }`: accessor properties of an object literal. Every expected output is what Node prints for the same program.
describe('object literal accessors', () =>
{
    it('a getter and a setter of one name receive the object as `this`', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const o: any = {
        n: 3,
        get twice() { return this.n * 2; },
        set twice(v) { this.n = v / 2; },
    };
    console.log(o.twice);
    o.twice = 20;
    console.log(o.n, o.twice);
    console.log(Object.keys(o).join(","));
    return 0 as i32;
}
`);
        assert.strictEqual(output, '6\n10 20\nn,twice\n');
    });

    it('computed and literal names, a setter alone, and a typed read of a getter', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const name = "x";
    let seen = 0;
    const o = {
        get [name + "y"]() { return "computed"; },
        get "a b"() { return 1; },
        set only(v: number) { seen = v; },
        get size() { return 7; },
    };
    const bag: any = o;
    bag.only = 5;
    const size: number = o.size;
    console.log(bag.xy, bag["a b"], bag.only, seen, size + 1);
    return 0 as i32;
}
`);
        assert.strictEqual(output, 'computed 1 undefined 5 8\n');
    });
});
