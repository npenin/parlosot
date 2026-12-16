import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a native class used as a value', () =>
{
    it('is a compile error that says so, not broken IR', () =>
    {
        assert.throws(() => runProgram(`
native class N { x: i32 = 1; }
function take(value: any): void { }
export function main(): i32
{
    take(N);
    return 0 as i32;
}
`), /'N' is a native class: it exists only at compile time/);
    });
});

describe('a plain class used as a value', () =>
{
    it('is a function whose properties are the statics and the prototype', () =>
    {
        const output = runProgram(`
class A
{
    static count: i32 = 3;
    x: i32 = 1;
}
function read(value: any): void
{
    console.log(typeof value);
    console.log(value.name);
    console.log(value.count);
    console.log(typeof value.prototype);
    console.log(value.prototype.constructor === value);
}
export function main(): i32
{
    read(A);
    const held: any = A;
    console.log(held === A);
    console.log(typeof A);
    const a: any = new A();
    console.log(a.constructor === A);
    console.log(new A().constructor.name);
    return 0 as i32;
}
`);
        assert.equal(output, 'function\nA\n3\nobject\ntrue\ntrue\nfunction\ntrue\nA\n');
    });

    it('is the same value when imported', () =>
    {
        const output = runProgram(`
import { A as B, give } from './a.js';
export function main(): i32
{
    const value: any = B;
    console.log(value === give());
    console.log(value.name);
    const error: any = new Error('m');
    console.log(error.constructor === Error);
    return 0 as i32;
}
`, { 'a.tsn': `
export class A { x: i32 = 1; }
export function give(): any { return A; }
` });
        assert.equal(output, 'true\nA\ntrue\n');
    });

    it('throws a TypeError when it is called without new', () =>
    {
        const output = runProgram(`
class A { }
function call(value: any): void
{
    try
    {
        value();
    }
    catch (error)
    {
        console.log(error instanceof TypeError);
        console.log((error as Error).message);
    }
}
export function main(): i32
{
    call(A);
    const holder: any = { A: A };
    try
    {
        holder.A();
    }
    catch (error)
    {
        console.log(error instanceof TypeError);
    }
    return 0 as i32;
}
`);
        assert.equal(output, "true\nClass constructor A cannot be invoked without 'new'\ntrue\n");
    });
});

describe('a class with members named like what the compiler keeps for it', () =>
{
    it('links', () =>
    {
        const output = runProgram(`
class A
{
    value(): i32 { return 2; }
}
export function main(): i32
{
    const held: any = A;
    console.log(held.name);
    console.log(new A().value());
    return 0 as i32;
}
`);
        assert.equal(output, 'A\n2\n');
    });
});

describe('an alias of a native class', () =>
{
    it('constructs and reaches the statics, and has no value of its own', () =>
    {
        const output = runProgram(`
native class N
{
    x: i32 = 4;
    static twice(value: i32): i32 { return value + value; }
}
export function main(): i32
{
    const E = N;
    console.log(new E().x);
    console.log(E.twice(5 as i32));
    return 0 as i32;
}
`);
        assert.equal(output, '4\n10\n');
    });
});
