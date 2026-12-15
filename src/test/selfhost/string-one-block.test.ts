/**
 * A string made at run time is one block: the 16 bytes of the object, then its bytes (`data` points just after the object), so a string costs
 * one allocation, not four. Its text must read back whole at every length (the room of a long `+=` is shared, not the same shape), under
 * collections, and for texts that are not ASCII.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/string-one-block.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// (the layout of a string as the emitters know it: the object, whose `data` is where its bytes are)
const prelude = `
native class Layout
{
    strLength: u32;
    byteLength: u32;
    data: RawPointer<u8>;
}

function inside(text: string): boolean
{
    const layout = text as unknown as Layout;
    const base = layout as unknown as RawPointer<u8>;
    if (layout.data === (base + (16 as u32)))
        return true;
    return false;
}
`;

const check = (title: string, body: string, expected: string) => it(title, () =>
{
    const output = runProgram(`'use native';
import { puts } from 'std:libc';
${prelude}
export function main(): i32
{
${body}
    return 0 as i32;
}
`);
    assert.strictEqual(output.trim(), expected);
});

describe('strings made at run time', () =>
{
    check('keep their bytes in the block of the object, for concatenation, slices and property names', `
    const joined = 'ab' + String(12);
    const part = 'hello world'.slice(3, 8);
    const names = Object.keys({ alpha: 1, beta: 2 });
    let found = 0;
    for (const text of [joined, part, names[0]!, names[1]!])
        if (inside(text)) found++;
    puts(found + ' ' + joined + ' ' + part + ' ' + names.join(','));`, '4 ab12 lo wo alpha,beta');

    check('are made right by `JSON.parse`, number conversion, `repeat`, case mapping, `fromCharCode`, `replace`, `padStart`, `trim` and `split`', `
    const parsed = JSON.parse('{"name":"h\\\\u00e9llo \\\\"q\\\\" \\\\\\\\ end","list":["a","\\\\u20ac"]}') as { name: string; list: string[] };
    puts(parsed.name + '|' + parsed.name.length + '|' + parsed.list[1] + '|' + parsed.list[1]!.length);
    puts([0, -7, 42, 4294967295, 1.5, -0.25, 1e21, 123456789.125].map(n => String(n)).join(' '));
    puts('ab'.repeat(3) + '|' + 'x'.repeat(0) + '|' + 'Hello Wörld'.toUpperCase() + '|' + 'Hello WÖrld'.toLowerCase());
    puts(String.fromCharCode(65) + String.fromCharCode(233) + String.fromCharCode(8364) + '|' + String.fromCharCode(8364).length);
    puts('a-b-c'.replace('-', '+') + ' ' + 'a-b-c'.replaceAll('-', '') + ' ' + '7'.padStart(3, '0') + ' [' + '  pad  '.trim() + '] ' + 'a b  c'.split(' ').length);
    puts('abc'.concat('d', 'e') + ' ' + 'xyz'.at(-1) + ' ' + 'xyz'.charAt(9).length + ' ' + 'xyz'.substring(2, 0));`,
    'héllo "q" \\ end|15|€|1\n0 -7 42 4294967295 1.5 -0.25 1e+21 123456789.125\nababab||HELLO WöRLD|hello wÖrld\nAé€|1\na+b-c abc 007 [pad] 4\nabcde z 0 xy');

    check('read back whole at the lengths around the room of a long concatenation', `
    let wrong = 0;
    for (const size of [0, 1, 2, 15, 16, 17, 254, 255, 256, 257, 1000])
    {
        let text = '';
        for (let i = 0; i < size; i++) text = text + String.fromCharCode(97 + (i % 26));
        const again = 'x'.repeat(size) + '';
        if (text.length !== size || again.length !== size) wrong++;
        if (size > 0 && (text.charAt(size - 1) !== String.fromCharCode(97 + ((size - 1) % 26)) || text.charAt(0) !== 'a')) wrong++;
        if (text.slice(0, size) !== text || (text + again).length !== 2 * size) wrong++;
    }
    puts('' + wrong);`, '0');

    check('count characters, not bytes, when they are not ASCII', `
    const word = 'héllo' + '€' + '\u{1F600}';
    const tail = word.slice(1, 4) + word.charAt(5);
    puts(word.length + ' ' + tail.length + ' ' + tail + ' ' + word.toUpperCase().length + ' ' + 'ab c '.trim() + '|' + 'a,b,,c'.split(',').length);`, '7 4 éll€ 7 ab c|4');

    check('survive collections while only a view of their bytes is held', `
    const kept: string[] = [];
    let big = 'abcdefgh';
    for (let i = 0; i < 8; i++) big = big + big;
    let wrong = 0;
    for (let i = 0; i < 60000; i++)
    {
        const text = 'k' + i + '_' + (i * 7);
        if (i % 1000 === 0) kept.push(text);
        if ((big + text).length !== 2048 + text.length) wrong++;
    }
    for (let i = 0; i < kept.length; i++)
        if (kept[i] !== 'k' + (i * 1000) + '_' + (i * 1000 * 7)) wrong++;
    puts(wrong + ' ' + kept.length);`, '0 60');
});
