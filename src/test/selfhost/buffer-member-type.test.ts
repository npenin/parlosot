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
});
