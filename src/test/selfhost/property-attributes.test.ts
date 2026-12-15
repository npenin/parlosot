import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// What a property is besides its value (js-object.tsn): enumerable / writable / configurable, accessors, extensibility.
// Every expected output is what Node prints for the same program.
describe('property attributes and accessors', () =>
{
    it('class accessors are accessor properties: typed, anonymous and inherited reads and writes, not enumerable', () =>
    {
        const output = runProgram(`
class Temperature
{
    celsius: number;
    constructor(c: number) { this.celsius = c; }
    get fahrenheit(): number { return this.celsius * 9 / 5 + 32; }
    set fahrenheit(f: number) { this.celsius = (f - 32) * 5 / 9; }
    describe(): string { return "t=" + this.celsius; }
}
class Hot extends Temperature
{
    get label(): string { return "hot " + this.fahrenheit; }
}
function anonymous(o: any): any { return o.fahrenheit; }
function write(o: any, value: number): void { o.fahrenheit = value; }

export function main(): i32
{
    const t = new Temperature(100);
    console.log(t.fahrenheit);
    t.fahrenheit = 32;
    console.log(t.celsius, anonymous(t));
    write(t, 212);
    console.log(t.celsius);
    const h = new Hot(50);
    console.log(h.label, h.describe());
    console.log(Object.keys(t).join(","), "fahrenheit" in t, "describe" in t);
    console.log(Object.keys({ ...t }).join(","));
    for (const k in h)
        console.log("key", k);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '212\n0 32\n100\nhot 122 t=50\ncelsius true true\ncelsius\nkey celsius\n');
    });

    it('defineProperty, getOwnPropertyDescriptor, freeze and seal, and the TypeErrors of refused writes', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const o: any = { a: 1, b: 2 };
    Object.defineProperty(o, "hidden", { value: 42, enumerable: false });
    console.log(Object.keys(o).join(","), o.hidden, Object.getOwnPropertyNames(o).join(","));
    const d = Object.getOwnPropertyDescriptor(o, "hidden");
    console.log(d.value, d.writable, d.enumerable, d.configurable);
    try { o.hidden = 7; console.log("no throw"); }
    catch (e) { console.log(e instanceof TypeError, e.message); }
    console.log(o.hidden);

    let backing = 10;
    Object.defineProperty(o, "computed", { get: () => backing * 2, set: (v: number) => { backing = v; }, enumerable: true, configurable: true });
    console.log(o.computed);
    o.computed = 5;
    console.log(o.computed, backing);

    const f = Object.freeze({ x: 1 });
    console.log(Object.isFrozen(f), Object.isSealed(f), Object.isExtensible(f));
    try { (f as any).y = 2; }
    catch (e) { console.log("add:", e.message); }
    try { delete (f as any).x; }
    catch (e) { console.log("delete:", e.message); }

    const s: any = Object.seal({ k: 1 });
    s.k = 3;
    console.log(s.k, Object.isSealed(s), Object.isFrozen(s));
    try { Object.defineProperty(o, "hidden", { value: 1 }); }
    catch (e) { console.log("redefine:", e.message); }
    Object.defineProperty(o, "a", { enumerable: false });
    console.log(Object.keys(o).join(","), o.a);
    return 0 as i32;
}
`);
        assert.strictEqual(output, [
            'a,b 42 a,b,hidden',
            '42 false false false',
            "true Cannot assign to read only property 'hidden' of object",
            '42',
            '20',
            '10 5',
            'true true false',
            'add: Cannot add property y, object is not extensible',
            "delete: Cannot delete property 'x' of #<Object>",
            '3 true false',
            'redefine: Cannot redefine property: hidden',
            'b,computed 1',
            '',
        ].join('\n'));
    });

    it('console.log shows an accessor as [Getter], [Setter] or [Getter/Setter] and does not call it', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const o: any = { a: 1 };
    let calls = 0;
    Object.defineProperty(o, "g", { get: () => { calls = calls + 1; return 7; }, enumerable: true });
    Object.defineProperty(o, "s", { set: (v: number) => { calls = calls + 100; }, enumerable: true });
    Object.defineProperty(o, "gs", { get: () => 1, set: (v: number) => { }, enumerable: true });
    const literal = { get lit() { return 5; }, set lit(v: number) { }, plain: 2 };
    console.log(o);
    console.log(literal);
    console.log({ inner: o });
    console.log(calls);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '{ a: 1, g: [Getter], s: [Setter], gs: [Getter/Setter] }\n{ lit: [Getter/Setter], plain: 2 }\n{ inner: { a: 1, g: [Getter], s: [Setter], gs: [Getter/Setter] } }\n0\n');
    });

    it('a write the cache remembered still sees a setter or a read-only property added to the prototype later', () =>
    {
        const output = runProgram(`
class Base { }
class Point extends Base
{
    x: number = 0;
}
function setY(p: any, value: number): void { p.y = value; }

export function main(): i32
{
    const first = new Point();
    setY(first, 1);
    let seen = 0;
    // (\`Base.prototype\` itself is not compiled yet: the prototype of \`Point.prototype\` is that object)
    const base: any = Object.getPrototypeOf(Object.getPrototypeOf(first));
    Object.defineProperty(base, "y", { set: (v: number) => { seen = v; }, configurable: true });
    const second = new Point();
    setY(second, 2);
    const one: any = first;
    const two: any = second;
    console.log(one.y, two.y, seen);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '1 undefined 2\n');
    });

    it('without a catch anywhere, a refused write stops the program as an uncaught TypeError', () =>
    {
        assert.throws(() => runProgram(`
class Gauge
{
    get level(): number { return 3; }
}
function poke(g: any): void { g.level = 4; }
export function main(): i32
{
    poke(new Gauge());
    return 0 as i32;
}
`), /Uncaught TypeError: Cannot set property level of #<Object> which has only a getter/);
    });

    it('says which write was refused when the runtime can throw it but nothing catches it', () =>
    {
        // a `Map` links the module that throws the `TypeError`
        assert.throws(() => runProgram(`
class Gauge
{
    get level(): number { return 3; }
}
function poke(g: any): void { g.level = 4; }
export function main(): i32
{
    const seen = new Map<string, number>();
    seen.set("a", 1);
    poke(new Gauge());
    return 0 as i32;
}
`), /Uncaught TypeError: Cannot set property level of #<Object> which has only a getter/);
    });
});
