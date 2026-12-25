/**
 * `String.prototype` as an object of the program: its methods are values and take any receiver.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/string-prototype.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('String.prototype', () =>
{
    it('is one object, with its methods and its constructor', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = String.prototype;
    console.log(typeof p, p === String.prototype, p.constructor === String, p.length);
    console.log(p.trim.name, p.trim.length, p.replace.length, p.indexOf.length, Object.keys(p).length);
    const d = Object.getOwnPropertyDescriptor(p, "trim"); console.log(d.writable, d.enumerable, d.configurable);
    console.log(Object.getPrototypeOf(id("a")) === p, Object.getPrototypeOf("a") === p, Object.getPrototypeOf(p) === Object.prototype);
    console.log(Object.prototype.toString.call(p), Object.prototype.toString.call(Number.prototype), Object.prototype.toString.call(Boolean.prototype));
    console.log("trim" in p, p.hasOwnProperty("at"), p.toString() === "", p.valueOf() === "");`), [
            'object true true 0',
            'trim 0 2 1 0',
            'true false true',
            'true true true',
            '[object String] [object Number] [object Boolean]',
            'true true true true',
        ]));

    it('converts any receiver to a string, and refuses undefined and null', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = String.prototype;
    console.log(p.trim.call(5) === "5", p.toUpperCase.call(true), p.slice.call({ toString() { return "object"; } }, 2, 4), p.indexOf.call([1, 2], ","));
    console.log(p.concat.call(1, 2, null), p.padStart.call(7, 3, "0"), p.at.call("abc", -1), p.split.call("a-b", "-").length);
    const trim = p.trim; for (const f of [() => trim(), () => p.trim.call(null), () => p.at.call(Symbol(), 0)]) { try { f(); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }
    const upper = Function.prototype.call.bind(String.prototype.toUpperCase); console.log(upper("x"));`), [
            'true TRUE je 1',
            '12null 007 c 2',
            'true',
            'true',
            'true',
            'X',
        ]));

    it('keeps toString and valueOf for strings', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = String.prototype;
    console.log(p.toString.call("a"), p.valueOf.call("b"));
    for (const f of [() => p.toString.call(5), () => p.valueOf.call({})]) { try { f(); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            'a b',
            'true',
            'true',
        ]));

    it('gives a string held as any what the program adds, but not when it replaces a name of its own', () =>
        assert.deepStrictEqual(runJavaScript(`
    String.prototype.shout = function (mark) { return this + mark; };
    console.log(id("hey").shout("!"), typeof id("x").shout);
    Object.prototype.kind = function () { return typeof this.length; };
    console.log(id("x").kind());`), [
            'hey! function',
            'number',
        ]));

    it('takes a RegExp or a function where the method allows one', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = String.prototype;
    console.log(p.replace.call("a1b2", /[0-9]/g, "#"), p.replace.call("ab", "b", function (m) { return m + m; }));
    console.log(p.split.call("a1b2c", /[0-9]/).join("|"), p.search.call("xyz", /z/), p.match.call("a1b2", /[0-9]/g).join());
    console.log(p.match.call("abc", "b")[0], p.search.call(120, 2));
    try { p.startsWith.call("a", /a/); } catch (e) { console.log(e instanceof TypeError); }`), [
            'a#b# abb',
            'a|b|c 2 1,2',
            'b 1',
            'true',
        ]));
});
