/**
 * `Number.prototype`, `Boolean.prototype`, `Symbol.prototype` and `BigInt.prototype` as objects of the program.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/primitive-prototypes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('the prototypes of the other primitives', () =>
{
    it('are the prototypes of their values', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(Object.getPrototypeOf(id(1)) === Number.prototype, Object.getPrototypeOf(id(true)) === Boolean.prototype);
    console.log(Object.getPrototypeOf(id(Symbol("s"))) === Symbol.prototype, Object.getPrototypeOf(id(BigInt(3))) === BigInt.prototype);
    console.log(Number.prototype.constructor === Number, Boolean.prototype.constructor === Boolean, Symbol.prototype.constructor === Symbol, BigInt.prototype.constructor === BigInt);
    console.log(Object.getPrototypeOf(Number.prototype) === Object.prototype, Object.getPrototypeOf(5) === Number.prototype, Object.getPrototypeOf(false) === Boolean.prototype);
    console.log(Number.prototype.toString.length, Boolean.prototype.toString.length, Symbol.prototype.valueOf.length, BigInt.prototype.toString.name);`), [
            'true true',
            'true true',
            'true true true true',
            'true true true',
            '1 0 0 toString',
        ]));

    it('take a receiver of their own kind only', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(Number.prototype.toString.call(255), Number.prototype.toString.call(255, 16), Number.prototype.valueOf.call(4) + 1);
    console.log(Boolean.prototype.toString.call(false), Boolean.prototype.valueOf.call(true), Symbol.prototype.toString.call(Symbol("s")), BigInt.prototype.toString.call(BigInt(12)));
    console.log(Number.prototype.toString(), Number.prototype.valueOf(), Boolean.prototype.toString(), Boolean.prototype.valueOf());
    const wrong = [() => Number.prototype.toString.call("1"), () => Boolean.prototype.valueOf.call(1), () => Symbol.prototype.toString.call("s"), () => BigInt.prototype.valueOf.call(1), () => Symbol.prototype.valueOf(), () => Number.prototype.valueOf.call(undefined)];
    for (const f of wrong) { try { f(); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            '255 ff 5',
            'false true Symbol(s) 12',
            '0 0 false false',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
        ]));

    it('give their values what the program adds', () =>
        assert.deepStrictEqual(runJavaScript(`
    Number.prototype.twice = function () { return this * 2; }; console.log(id(4).twice());
    Boolean.prototype.not = function () { return this == false; }; console.log(id(true).not());
    Symbol.prototype.text = function () { return this.toString(); }; console.log(id(Symbol("t")).text());`), [
            '8',
            'false',
            'Symbol(t)',
        ]));

    it('say the description and the kind of a symbol', () =>
        assert.deepStrictEqual(runJavaScript(`
    const d = Object.getOwnPropertyDescriptor(Symbol.prototype, "description"); console.log(typeof d.get, d.set, d.enumerable, d.configurable);
    console.log(id(Symbol("x")).description, Symbol.prototype[Symbol.toStringTag], BigInt.prototype[Symbol.toStringTag]);
    const s = Symbol("y"); console.log(Symbol.prototype[Symbol.toPrimitive].call(s) === s);`), [
            'function undefined false true',
            'x Symbol BigInt',
            'true',
        ]));

    it('write a number in a base, which must be from 2 to 36', () =>
        assert.deepStrictEqual(runJavaScript(`
    const text = Number.prototype.toString; console.log(text.call(255, 2), text.call(255), text.call(255, undefined), text.call(0.5, 2), Number.prototype.toString(2));
    for (const base of [1, 37]) { try { text.call(5, base); console.log("none"); } catch (e) { console.log(e instanceof RangeError); } }`), [
            '11111111 255 255 0.1 0',
            'true',
            'true',
        ]));
});
