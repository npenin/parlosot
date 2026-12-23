/**
 * `text.buffer` is a `Uint8Array` as the runtime declares it, in a file that imports the class `Uint8Array` or none at all: `.length` and
 * `[i]` read the bytes (they used to read `undefined` and `NaN`, with no error, unless the file annotated the variable `: Uint8Array`).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/buffer-member-type.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const program = (imports: string) => `'use native';
import { puts } from 'std:libc';
import { ECMAScriptString } from '../src/compiler/plugins/ecmascript-base/string.js';
${imports}
export function main(): i32
{
    const text = 'hello';
    const bytes = (text as unknown as ECMAScriptString).buffer;
    const length = bytes.length;
    const first = bytes[0 as u32] as number;
    puts('len ' + length + ' first ' + first);
    return 0 as i32;
}
`;

describe('the type of what `.buffer` gives', () =>
{
    it('is a Uint8Array when the file imports the class and never names it', () =>
    {
        assert.strictEqual(runProgram(program(`import { Uint8Array } from '../src/compiler/plugins/ecmascript-base/uint8array.js';`)).trim(), 'len 5 first 104');
    });

    it('is a Uint8Array when the file imports nothing else', () =>
    {
        assert.strictEqual(runProgram(program('')).trim(), 'len 5 first 104');
    });

    // (a variable index and a constant one are typed apart; `KeyIndex` holds a `Uint32Array`, 31 buckets once it is filled)
    const byIndex = (imports: string) => `'use native';
import { printf } from 'std:libc';
import { ECMAScriptString } from '../src/compiler/plugins/ecmascript-base/string.js';
import { KeyIndex } from '../src/compiler/plugins/ecmascript-base/collections.js';
${imports}
function sum(text: ECMAScriptString): number
{
    let total = 0;
    const bytes = text.buffer;
    for (let i = 0 as u32; i < bytes.length; i++)
        total = total + (bytes[i] as number);
    return total;
}
function hash(text: ECMAScriptString): number
{
    let result = 5381;
    const bytes = text.buffer;
    for (let i = 0 as u32; i < bytes.length; i++)
        result = (result * 33 + (bytes[i] ?? 0)) % 1000000007;
    return result;
}
function occupied(index: KeyIndex): number
{
    let total = 0;
    const buckets = index.buckets;
    for (let i = 0 as u32; i < buckets.length; i++)
        total = total + (buckets[i] as number);
    return total;
}
export function main(): i32
{
    const index = new KeyIndex();
    const keys: string[] = ['a', 'b'];
    for (let i = 0; i < 16; i++)
        index.ready(keys, 2 as u32, 1);
    printf("%.0f %.0f %.0f\\n", sum("AB"), hash("AB"), occupied(index));
    return 0 as i32;
}
`;

    it('gives its elements at a variable index when the file imports the class and never names it', () =>
    {
        assert.strictEqual(runProgram(byIndex(`import { Uint8Array, Uint32Array } from '../src/compiler/plugins/ecmascript-base/uint8array.js';`)), '131 5862120 3\n');
    });

    it('gives its elements at a variable index when the file imports nothing else', () =>
    {
        assert.strictEqual(runProgram(byIndex('')), '131 5862120 3\n');
    });
});
