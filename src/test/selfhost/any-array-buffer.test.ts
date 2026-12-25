/**
 * An `ArrayBuffer` held as `any`: a native object without a tag of its own, whose members come from the table its class registered.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/any-array-buffer.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('an ArrayBuffer held as any', () =>
{
    it('has its length and its slice, and nothing of what the class keeps to itself', () =>
        assert.deepStrictEqual(runJavaScript(`
    const b = id(new ArrayBuffer(8));
    new Uint8Array(b)[3] = 9;
    const part = b.slice(2, -2);
    console.log(b.byteLength, part.byteLength, new Uint8Array(part).join(), b.slice().byteLength, part.slice(1).byteLength);
    console.log(b.address, b.borrowed, b.length, typeof b, 'byteLength' in b, 'address' in b);`),
        ['8 4 0,9,0,0 8 3', 'undefined undefined undefined object true false']));

    it('keeps the error of a class without a table', () =>
        assert.strictEqual(runProgram(`
native class Token { kind: number; constructor(kind: number) { this.kind = kind; } }
export function main(): i32
{
    const typed = new Token(3), t: any = typed;
    try { console.log(t.kind); } catch (e) { console.log(e.message); }
    console.log(t.other);
    return 0 as i32;
}
`), "Cannot read 'kind' of a native object held as 'any'\nundefined\n"));

    it('is the only native object a typed array takes for a buffer', () =>
        assert.strictEqual(runProgram(`
native class Token { kind: number; size: number; constructor(kind: number) { this.kind = kind; this.size = 5; } }
function attempt(value: any): void
{
    try { console.log(new Uint8Array(value).length); } catch (e) { console.log(e instanceof TypeError, e.message); }
}
export function main(): i32
{
    const typed = new Token(3);
    attempt(typed);
    const list: Token[] = [typed], held: any = list;
    attempt(held[0]);
    attempt(new ArrayBuffer(6));
    return 0 as i32;
}
`), "0\ntrue Cannot make a typed array of a native object held as 'any'\n6\n"));

    it('is not mistaken for another native object by a typed array', () =>
        assert.deepStrictEqual(runJavaScript(`
    console.log(new Uint8Array(id(new WeakMap())).length, new Uint8Array(id(new ArrayBuffer(3))).length);`), ['0 3']));
});
