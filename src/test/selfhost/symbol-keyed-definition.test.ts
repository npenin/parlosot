/**
 * `Object.defineProperty` and `Object.getOwnPropertyDescriptor` with a symbol as the key: the property a read by that symbol finds.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/symbol-keyed-definition.test.js
 */
import { it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

it('defines and describes a property whose key is a symbol', () =>
    assert.deepStrictEqual(runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `export function run() {
    const o = {}, own = Symbol("own");
    Object.defineProperty(o, Symbol.toStringTag, { value: "Q", configurable: true });
    Object.defineProperty(o, own, { value: 2, enumerable: true });
    console.log(o[Symbol.toStringTag], o[own]);
    o[Symbol.iterator] = 3;
    const d = Object.getOwnPropertyDescriptor(o, Symbol.iterator);
    console.log(d.value, d.writable, Object.getOwnPropertyDescriptor(o, own).writable);
    console.log(Object.getOwnPropertyDescriptor(o, "Symbol(own)") === undefined);
}
` }).trim().split('\n'), ['Q 2', '3 true false', 'true']));
