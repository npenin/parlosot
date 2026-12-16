import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';
import { anyType, classValueOf, type ClassType } from '../../compiler/semantic/plugins/type-inference/_types.js';
import { isAssignableTo } from '../../compiler/semantic/plugins/type-inference/_type-match.js';

function cls(name: string): ClassType<unknown>
{
    const object = () => ({ kind: 'object' as const, properties: new Map(), callSignatures: [], indexSignature: undefined });
    return { kind: 'class', name, superClass: undefined, interfaces: [], constructors: [], instanceType: object(), staticType: object() } as unknown as ClassType<unknown>;
}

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

describe('`typeof A`, the type of a class', () =>
{
    const classes = `
class A
{
    static count: i32 = 3;
    x: i32 = 1;
    static make(): A { return new A(); }
    static get doubled(): i32 { return A.count + A.count; }
}
class B extends A
{
    y: i32 = 2;
    static override make(): A { const made = new B(); made.x = 7 as i32; return made; }
}
`;

    it('reaches the statics of the class it holds', () =>
    {
        const output = runProgram(`${classes}
function use(c: typeof A): void
{
    console.log(c.name);
    console.log(c.count);
    console.log(c.make().x);
    console.log(c.doubled);
    console.log(c.prototype.constructor === c);
}
export function main(): i32
{
    use(A);
    use(B);
    const held: typeof A = B;
    console.log(held.make().x);
    held.count = 10 as i32;
    console.log(held.count);
    console.log(A.count);
    const other = A;
    other.count = 4 as i32;
    console.log(A.count);
    console.log(A.name);
    console.log(typeof A.prototype);
    return 0 as i32;
}
`);
        assert.equal(output, 'A\n3\n1\n6\ntrue\nB\n3\n7\n6\ntrue\n7\n10\n3\n4\nA\nobject\n');
    });

    // (the compiler checks no assignment: the relation is what overloads and conditional types ask)
    it('is not the type of an instance', () =>
    {
        const base = cls('A');
        const derived = { ...cls('B'), superClass: base };
        assert.equal(isAssignableTo(classValueOf(base), base), false);
        assert.equal(isAssignableTo(base, classValueOf(base)), false);
        assert.equal(isAssignableTo(classValueOf(derived), classValueOf(base)), true);
        assert.equal(isAssignableTo(classValueOf(base), classValueOf(derived)), false);
        assert.equal(isAssignableTo(classValueOf(base), anyType), true);
    });
});

describe('`new` on a value', () =>
{
    const classes = `
class A
{
    x: i32 = 1;
    constructor(public y: i32 = 5 as i32) { }
}
class B extends A
{
    z: i32 = 2;
}
class Empty
{
    hello(): string { return "hello"; }
}
`;

    it('constructs the class a value holds', () =>
    {
        const output = runProgram(`${classes}
function typed(c: typeof A): A { return new c(9 as i32); }
function untyped(c: any): any { return new c(8 as i32); }
export function main(): i32
{
    console.log(typed(A).y);
    console.log(typed(B).x);
    const b = untyped(B);
    console.log(b.y + b.z);
    console.log(b.constructor === B);
    const held: any = A;
    console.log(new held().y);
    console.log(untyped(Empty).hello());
    return 0 as i32;
}
`);
        assert.equal(output, '9\n1\n10\ntrue\n5\nhello\n');
    });

    it('is a TypeError for what is no function', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const value: any = 4;
    try
    {
        new value();
    }
    catch (error)
    {
        console.log(error instanceof TypeError);
    }
    return 0 as i32;
}
`);
        assert.equal(output, 'true\n');
    });

    it('constructs with a function in a .js module', () =>
    {
        const output = runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `
function Point(x) { this.x = x; }
Point.prototype.twice = function () { return this.x + this.x; };
function Boxed() { return { x: 12 }; }
export function run()
{
    const p = new Point(3);
    console.log(p.x);
    console.log(p.twice());
    console.log(new Boxed().x);
}
` });
        assert.equal(output, '3\n6\n12\n');
    });

    it('is the only way to call a class in .tsn', () =>
    {
        assert.throws(() => runProgram(`${classes}
export function main(): i32
{
    A();
    return 0 as i32;
}
`), /cannot be invoked without 'new'/);
    });
});

describe('`instanceof` a value', () =>
{
    it('asks the function a value holds', () =>
    {
        const output = runProgram(`
class A { x: i32 = 1; }
class B extends A { }
class C { }
function typed(value: any, c: typeof A): boolean { return value instanceof c; }
function untyped(value: any, c: any): boolean { return value instanceof c; }
export function main(): i32
{
    const b = new B();
    console.log(typed(b, A));
    console.log(typed(new C(), A));
    console.log(untyped(b, B));
    console.log(untyped(new A(), B));
    console.log(untyped(4, A));
    console.log(untyped(undefined, A));
    console.log(untyped([1], A));
    console.log(untyped("text", A));
    console.log(untyped(new A(), new A().constructor));
    const held: any = B;
    const test = (value: any): boolean => value instanceof held;
    console.log(test(b));
    if (b instanceof held)
        console.log(b.x);
    try
    {
        untyped(b, 4);
    }
    catch (error)
    {
        console.log(error instanceof TypeError);
    }
    return 0 as i32;
}
`);
        assert.equal(output, 'true\nfalse\ntrue\nfalse\nfalse\nfalse\nfalse\nfalse\ntrue\ntrue\n1\ntrue\n');
    });

    it('asks a constructor function of a .js module', () =>
    {
        const output = runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `
function Point(x) { this.x = x; }
function Other() { }
export function run()
{
    const p = new Point(1);
    console.log(p instanceof Point);
    console.log(p instanceof Other);
    const c = Point;
    console.log(p instanceof c);
}
` });
        assert.equal(output, 'true\nfalse\ntrue\n');
    });
});

describe('a static member a class inherits', () =>
{
    const main = `
export function main(): i32
{
    console.log(D.describe());
    console.log(E.describe());
    console.log(D.size);
    D.count = 4;
    console.log(Base.count);
    console.log(E.count);
    const describe = E.describe;
    console.log(describe());
    return 0 as i32;
}
`;
    const members = `
    static count: number = 1;
    static describe(): string { return "base"; }
    static get size(): number { return 3; }
`;

    for (const [kind, modifier] of [['plain', ''], ['native', 'native ']] as const)
    {
        it(`is the one of the ${kind} class that declares it`, () =>
        {
            const output = runProgram(`
${modifier}class Base
{
    x: i32 = 0;${members}}
${modifier}class D extends Base { }
${modifier}class E extends D { }
${main}`);
            // (a write through a subclass of a plain class gives that subclass a property of its own, as in JavaScript)
            assert.equal(output, kind === 'plain' ? 'base\nbase\n3\n1\n4\nbase\n' : 'base\nbase\n3\n4\n4\nbase\n');
        });
    }

    it('is found through a base class of another module', () =>
    {
        const output = runProgram(`
import { Base } from './base.js';
class D extends Base { }
export function main(): i32
{
    console.log(D.describe());
    console.log(D.size);
    return 0 as i32;
}
`, { 'base.ts': `export class Base
{${members}}
` });
        assert.equal(output, 'base\n3\n');
    });
});

describe('`name` and `length` of a function', () =>
{
    it('are what it is declared with', () =>
    {
        const output = runProgram(`
function add(a: number, b: number = 2): number { return a + b; }
function none(): void { }
class A { constructor(a: number, b: number) { } }
class B extends A { }
export function main(): i32
{
    console.log(add.name, add.length);
    const g: any = add;
    console.log(g.name, g.length);
    const s: string = none.name;
    console.log(s, none.length);
    console.log(A.name, A.length, B.length);
    const c: any = A;
    console.log(c.name, c.length);
    return 0 as i32;
}
`);
        assert.equal(output, 'add 1\nadd 1\nnone 0\nA 2 0\nA 2\n');
    });

    it('are read in a .js module', () =>
    {
        const output = runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `
function pair(a, b) { return a; }
export function run()
{
    console.log(pair.name, pair.length);
    const f = pair;
    console.log(f.name, f.length);
}
` });
        assert.equal(output, 'pair 2\npair 2\n');
    });
});
