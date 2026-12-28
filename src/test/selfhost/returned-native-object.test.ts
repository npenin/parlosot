/**
 * A native object returned by a function that is called as an `any`: it keeps the members of its class.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/returned-native-object.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a native object a function returns to code that knows no types', () =>
{
    const run = (body: string, before = ''): string => runProgram(`${before}\nexport function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`, {}, 'main.ts').trimEnd();

    it('is an object with its members', () => assert.strictEqual(run(`
    const f: any = () => new ArrayBuffer(8);
    const made: any = f();
    console.log(typeof made, made.byteLength, f().byteLength);
    const view: any = () => new Uint8Array(5);
    console.log(view().length);`), 'object 8 8\n5'));

    it('keeps them from a method', () => assert.strictEqual(run(`
    const holder: any = new Holder(), literal: any = { make() { return new ArrayBuffer(4); } };
    console.log(holder.make().byteLength, literal.make().byteLength);`,
    'class Holder { make(): ArrayBuffer { return new ArrayBuffer(3); } }'), '3 4'));

    it('keeps them through a function type that says less', () => assert.strictEqual(run(`
    const loose: () => any = () => new ArrayBuffer(8);
    const inner = (): ArrayBuffer => new ArrayBuffer(9);
    const looser: () => unknown = inner;
    const held: any = looser;
    console.log(loose().byteLength, held().byteLength);`), '8 9'));

    it('is walked when it is the iterator of a class', () => assert.strictEqual(run(`
    const held: any = new Names();
    let text = '';
    for (const name of held) text += name;
    console.log(text, [...held].length);`,
    "class Names { names = new Set<string>(['x', 'y']); [Symbol.iterator]() { return this.names.values(); } }"), 'xy 2'));

    it('is a symbol when it is one', () => assert.strictEqual(run(`
    const f: any = () => Symbol('q');
    console.log(typeof f());`), 'symbol'));
});
