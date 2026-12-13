import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const lines = (declarations: string, main: string, files: Record<string, string> = {}) => runProgram(`
import { puts } from 'std:libc';
${declarations}
export function main(): i32
{
${main}
    return 0 as i32;
}
`, files).split('\n').slice(0, -1);

describe('strings in conditions, `substring()` and number `toString()`', () =>
{
    it('the empty string is falsy in every condition', () =>
    {
        assert.deepStrictEqual(lines(`
interface Named { name: string }
function empty(): string { return ""; }
function optional(s?: string) { puts(s ? "T" : "F"); }
`, `
    const s: string = "";
    if (s) puts("T"); else puts("F");
    puts("" + !s);
    puts(s ? "T" : "F");
    puts(s || "or");
    if (s && "x") puts("T"); else puts("F");
    let count = 0;
    while (s || count < 2) count++;
    for (; s;) { count = 9; break; }
    do { count++; } while (s);
    puts("" + count);
    const o: Named = { name: "" };
    puts(o.name ? "T" : "F");
    puts(empty() ? "T" : "F");
    optional("");
    optional();
    optional("a");
    puts("" + ["", "x"].filter(x => x).length);
`), ['F', 'true', 'F', 'or', 'F', '3', 'F', 'F', 'F', 'F', 'T', '1']);
    });

    it('`a && b` is the falsy `a` when the result can hold it', () =>
    {
        assert.deepStrictEqual(lines(`
function text(s?: string) { return s && "e"; }
function size(s?: string) { return s && 3; }
`, `
    const s: string = "";
    puts(s && "e");
    puts("" + (s && "e").length);
    puts(text("") ?? "absent");
    puts(text() ?? "absent");
    puts(text("a") ?? "absent");
    puts("[" + size("") + "]");
    const zero = 0;
    puts("" + (zero && 2));
    const nan: number = 0 / 0;
    puts("" + (nan && 1));
`), ['', '0', '', 'absent', 'e', '[]', '0', 'NaN']);
    });

    it('`substring()` clamps, swaps and keeps the length', () =>
    {
        assert.deepStrictEqual(lines('', `
    const s = "hé" + "llo€";
    const p = s.substring(1, 3);
    puts(p);
    puts("" + p.length);
    puts(s.substring(3, 1));
    puts(p.substring(1));
    puts("" + s.substring(5).length);
    puts(s.substring(-2, 1));
    puts("[" + s.substring(4, 4) + "]");
`), ['él', '2', 'él', 'l', '1', 'h', '[]']);
    });

    it('`toString()` on fixed-width numbers, here and in an imported module', () =>
    {
        assert.deepStrictEqual(lines(`
import { show } from './lib';
function local(u: u32, i: i32, b: u8) { puts(u.toString()); puts(i.toString()); puts(b.toString()); }
`, `
    local(4000000000 as u32, -5 as i32, 200 as u8);
    puts("abc".length.toString());
    show(5, 7 as u32);
`, {
            'lib.ts': `import { puts } from 'std:libc';
export function show(n: number, u: u32) { puts(n.toString()); puts(u.toString()); puts((n + 1).toString()); puts(\`\${n}\`); }
`
        }), ['4000000000', '-5', '200', '3', '5', '7', '6', '5']);
    });
});
