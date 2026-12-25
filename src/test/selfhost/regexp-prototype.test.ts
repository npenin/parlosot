/**
 * `RegExp.prototype`: an object with the methods and the getters of a RegExp.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/regexp-prototype.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('RegExp.prototype', () =>
{
    it('has the methods and the getters', () =>
        assert.deepStrictEqual(runJavaScript(`
    const p = id(RegExp.prototype); console.log(p.exec.length, p.test.length, p.toString.length, p.exec.name, p.constructor === RegExp, Object.prototype.toString.call(p));
    for (const n of ["flags", "global", "ignoreCase", "multiline", "source", "sticky"]) { const d = Object.getOwnPropertyDescriptor(p, n); console.log(d.get.name, d.get.length, d.set, d.enumerable, d.configurable, d.get.call(/x/gi)); }
    console.log(p.global, p.source, p.flags === "", p.toString());`), [
            '1 1 0 exec true [object Object]',
            'get flags 0 undefined false true gi',
            'get global 0 undefined false true true',
            'get ignoreCase 0 undefined false true true',
            'get multiline 0 undefined false true false',
            'get source 0 undefined false true x',
            'get sticky 0 undefined false true false',
            'undefined (?:) true /(?:)/',
        ]));

    it('is what getPrototypeOf gives', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(Object.getPrototypeOf(id(/a/)) === RegExp.prototype, Object.getPrototypeOf(/a/) === RegExp.prototype, Object.getPrototypeOf(id(RegExp.prototype)) === Object.prototype, RegExp.prototype.isPrototypeOf(id(/a/)));`), [
            'true true true true',
        ]));

    it('works through call, and refuses another receiver', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(RegExp.prototype.exec.call(/b/, "ab").index, RegExp.prototype.test.call(/b/, "a"), RegExp.prototype.toString.call(/b/g));
    const source = Object.getOwnPropertyDescriptor(RegExp.prototype, "source").get; const global = Object.getOwnPropertyDescriptor(RegExp.prototype, "global").get; const flags = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get;
    for (const f of [() => RegExp.prototype.exec.call({}, "a"), () => RegExp.prototype.exec.call(RegExp.prototype, "a"), () => RegExp.prototype.test.call({}, "a"), () => RegExp.prototype.test.call(1, "a"), () => source.call({}), () => global.call("a"), () => flags.call(1), () => RegExp.prototype.toString.call("a")]) { try { f(); console.log("none"); } catch (e) { console.log(e instanceof TypeError); } }`), [
            '1 false /b/g',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
            'true',
        ]));

    it('test, toString and flags take any object', () =>
        assert.deepStrictEqual(runJavaScript(`
    const like = id({ source: "s", flags: "f", exec(t) { return t === "yes" ? {} : null; } });
    console.log(RegExp.prototype.test.call(like, "yes"), RegExp.prototype.test.call(like, "no"), RegExp.prototype.toString.call(like));
    const flags = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get; console.log(flags.call({ global: 1, sticky: true, ignoreCase: 0, multiline: "x", unicode: true }), flags.call(/a/yg));
    const own = id(/a/); own.exec = function () { return null; }; console.log(own.test("a")); try { RegExp.prototype.test.call({ exec() { return 1; } }, ""); } catch (e) { console.log(e instanceof TypeError); }`), [
            'true false /s/f',
            'gmuy gy',
            'false',
            'true',
        ]));

    it('lends a method the program adds', () =>
        assert.deepStrictEqual(runJavaScript(`
    RegExp.prototype.count = function (t) { let n = 0; while (this.test(t)) n++; return n; }; console.log(id(/a/g).count("banana")); delete RegExp.prototype.count; try { id(/a/g).count("a"); } catch (e) { console.log(e instanceof TypeError); }`), [
            '3',
            'true',
        ]));
});
