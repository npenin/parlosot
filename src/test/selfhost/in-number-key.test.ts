/**
 * `key in object` where the key is no string: a number or a boolean is read as its text.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/in-number-key.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';

describe('in with a number key', () =>
{
    it('finds the property of that name', () =>
        assert.deepStrictEqual(runJavaScript(`
    const o = id({ 0: "a", 2: "c", true: 1 }); const i = 2; let k = 0; const t = { a: 1 };
    console.log(0 in o, 1 in o, i in o, k in o, k + 1 in o, 1.5 in o, true in o, false in o, 0 in t);
    const c = Object.create(o); console.log(2 in c, 3 in c);
    const a = id([1, 2]); console.log(1 in a, 2 in a, "length" in a, "1" in a);`), [
            'true false true true false false true false false',
            'true false',
            'true false true true',
        ]));
});
