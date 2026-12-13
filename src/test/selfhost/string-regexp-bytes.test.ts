import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const lines = (source: string) => runProgram(`
import { puts } from 'std:libc';
export function main(): i32
{
${source}
    return 0 as i32;
}
`).trimEnd().split('\n');

describe('regular expressions on multibyte strings, bytes and conversions to text', () =>
{
    it('RegExp positions count characters', () =>
    {
        assert.deepStrictEqual(lines(`
    const s = "héé-ab12";
    const word = /[a-z]+[0-9]+/;
    const found = s.match(word);
    if (found) puts(found[0] as string);
    puts("" + s.search(word));
    puts(s.replace(/-/, "+") + " " + s.split(/-/).join("|") + " " + s.replace(/é/g, "e") + " " + s.replace(/(é)é/, "à$1€"));
    const g = /é/g;
    const first = g.exec(s);
    if (first) puts("" + first.index + " " + g.lastIndex);
    const second = g.exec(s);
    if (second) puts("" + second.index + " " + g.lastIndex);
`), ['ab12', '4', 'héé+ab12 héé|ab12 hee-ab12 hàé€-ab12', '1 2', '2 3']);
    });

    it('RegExp keeps a multibyte character whole', () =>
    {
        assert.deepStrictEqual(lines(`
    puts("éé€ x".replace(/./g, "[$&]"));
    puts("aé€".replace(/[^a]/g, "_") + " " + "éééa".replace(/é+/, "-") + " " + "ééa".replace(/é{2}/, "-") + " " + "é€".replace(/x*/g, "-"));
`), ['[é][é][€][ ][x]', 'a__ -a -a -é-€-']);
    });

    it('RegExp classes and escapes name characters, not bytes', () =>
    {
        assert.deepStrictEqual(lines(`
    puts("aè€é-à".replace(/[é€]/g, "_") + " " + "aè€é".replace(/[^é]/g, "_") + " " + "aàçêz".replace(/[à-é]/g, "_"));
    puts("é1 è".replace(/\\W/g, "_") + " " + "é1".replace(/\\d/g, "_") + " " + "aé€".replace(/\\u00e9/, "_") + " " + "a€€".replace(/\\u20ac+/, "_"));
`), ['aè__-à ___é a__êz', '_1__ é_ a_€ a_']);
    });

    it('the byte 255 is not undefined', () =>
    {
        assert.deepStrictEqual(lines(`
    const bytes = new Uint8Array(1 as u32);
    bytes[0] = 255 as u8;
    const direct = bytes[0] ?? 0;
    const kept = bytes[0];
    puts("" + (direct as number) + " " + ((kept ?? 0) as number));
`), ['255 255']);
    });

    it('a byte array reads unsigned bytes, at constant indexes too', () =>
    {
        assert.deepStrictEqual(runProgram(`'use native';
import { puts } from 'std:libc';
function check(p: Uint8Array, i: u32): void
{
    p[i] = 200 as u8;
    p[1] = 255 as u8;
    const wide = p[i] as u32;
    const plain = p[i] as number;
    const last = p[1];
    puts("" + (wide as number) + " " + plain + " " + (p[0] as number) + " " + (last as number) + " " + (p[i] > (127 as u8)));
}
export function main(): i32
{
    check(new Uint8Array(4), 0 as u32);
    return 0 as i32;
}
`).trimEnd().split('\n'), ['200 200 200 255 true']);
    });

    it('booleans and fixed-width numbers convert to text', () =>
    {
        assert.deepStrictEqual(lines(`
    const a = 1;
    const no = false;
    puts((a === 1).toString() + " " + (a !== 1).toString() + " " + no.toString() + " " + String(false));
    const u = 4000000000 as u32;
    const i = -3 as i32;
    const c = 200 as u8;
    puts("x" + u + " " + i + " " + c);
    puts(u.toString() + " " + i.toString() + " " + String(c));
`), ['true false false false', 'x4000000000 -3 200', '4000000000 -3 200']);
    });

    it('an absent optional number or boolean converts to `undefined`, not to a value', () =>
    {
        assert.deepStrictEqual(runProgram(`
import { puts } from 'std:libc';
function show(n?: number, b?: boolean): void
{
    puts("" + n + " " + b);
}
export function main(): i32
{
    show();
    show(0, false);
    return 0 as i32;
}
`).trimEnd().split('\n'), ['undefined undefined', '0 false']);
    });
});
