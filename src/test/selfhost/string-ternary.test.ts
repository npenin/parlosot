import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const lib = `
export interface Box { esc: string | undefined; name?: string; }
export function esc(b: Box, c: boolean): string | undefined { return c ? 'none' : b.esc; }
export const K = true ? "modk" : "modj";
`;

describe('a ternary of strings', () =>
{
    it('of literals and `string | undefined`, printed or given to `puts`', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
function pick(c: boolean): string | undefined { return c ? "x" : undefined; }
export function main(): i32
{
    let c = true;
    let d = false;
    puts(c ? "yes" : "no");
    puts(d ? "yes" : "nope");
    const s = c ? "aa" : "bb";
    console.log(s);
    puts(s);
    console.log(c ? "lit" : "other");
    console.log(\`t=\${d ? "p" : "q"}\`);
    const u: string | undefined = c ? "u1" : undefined;
    console.log(u);
    console.log(\`u=\${u}\`);
    const p = pick(true);
    console.log(p);
    if (p) puts(p);
    console.log(pick(false));
    console.log(\`n=\${pick(false)}\`);
    const q = c ? p : "zz";
    console.log(q);
    return 0;
}
`);
        assert.deepStrictEqual(out.trimEnd().split('\n'), [
            'yes',
            'nope',
            'aa',
            'aa',
            'lit',
            't=q',
            'u1',
            'u=u1',
            'x',
            'x',
            'undefined',
            'n=undefined',
            'x',
        ]);
    });

    it('mixing literals with `string` variables and optional fields, nested and with `??`', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
class P { esc: string | undefined; other?: string; constructor(e: string | undefined) { this.esc = e; }
    pick(c: boolean) { return c ? 'none' : this.esc; }
    ann(c: boolean): string | undefined { return c ? 'none' : this.esc; } }
function text2(): string { return "fn" + "text"; }
export function main(): i32
{
    let c = true;
    let d = false;
    let text = "he" + "llo";
    let u: string | undefined = "u";
    puts(c ? 'literal' : text);
    puts(d ? 'literal' : text);
    puts(d ? text : 'literal2');
    puts(d ? 'literal' : text2());
    puts(d ? 'a' : (u ?? 'b'));
    puts(c ? (d ? 'x' : u ?? text) : 'z');
    const n = c ? (d ? 'x' : text) : u ?? 'z';
    puts(n);
    console.log(n);
    const p = new P("esc!");
    console.log(p.pick(true));
    console.log(p.pick(false));
    console.log(\`\${p.ann(false)} \${p.ann(true)}\`);
    console.log(d ? 'none' : p.esc);
    console.log(\`v=\${d ? 'none' : p.esc}\`);
    const m = d ? 'none' : p.esc;
    console.log(m);
    if (m) puts(m);
    puts(p.pick(false) ?? "nil");
    puts(d ? 'none' : p.esc ?? "nil");
    const q = new P(undefined);
    console.log(q.pick(false));
    console.log(d ? 'none' : q.esc);
    puts(d ? p.other ?? "o" : p.esc!);
    let v = u ? u : "w";
    puts(v);
    puts(text || "w");
    puts(c && text);
    return 0;
}
`);
        assert.deepStrictEqual(out.trimEnd().split('\n'), [
            'literal',
            'hello',
            'literal2',
            'fntext',
            'u',
            'u',
            'hello',
            'hello',
            'none',
            'esc!',
            'esc! none',
            'esc!',
            'v=esc!',
            'esc!',
            'esc!',
            'esc!',
            'esc!',
            'undefined',
            'undefined',
            'esc!',
            'u',
            'hello',
            'hello',
        ]);
    });

    it('across modules, with literal unions, `any`, `null` and computed branches', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
import { esc, K, Box } from './lib.js';
type M = 'on' | 'off';
function show(m: M, c: boolean) { puts(c ? m : 'maybe'); puts(!c ? 'maybe' : m); console.log(c ? 'x' : m); }
function anyv(v: any, c: boolean) { puts(c ? "lit" : (v as string)); puts(c ? (v as string) : "lit2"); const s: string = c ? v : "d"; puts(s); console.log(c ? "q" : v); console.log(c ? v : "q"); }
function unk(v: unknown, c: boolean) { if (typeof v === 'string') puts(c ? v : "no"); }
const G: string | undefined = "glob";
export function main(): i32
{
    let c = true; let d = false;
    show('on', true);
    anyv("anystr", true);
    anyv("anystr2", false);
    unk("unk", true);
    const b: Box = { esc: "bx" };
    console.log(esc(b, false));
    puts(esc(b, false)!);
    puts(esc(b, true) ?? 'z');
    puts(d ? K : b.name ?? K);
    puts(c ? K : "other");
    puts(c ? G ?? "g" : "h");
    puts(d ? "h" : G!);
    let n: string | null = c ? "nn" : null;
    puts(n!);
    console.log(d ? "nn" : null);
    puts(c ? "a" + "b" : "c");
    puts(d ? "c" : (5).toString());
    puts((c ? "a" : "b") + (d ? "c" : "e"));
    const arr = ["r", "s"];
    puts(c ? arr[0] : "none");
    puts(c ? arr[1]! : b.esc!);
    console.log([c ? "in" : "arr", d ? "x" : b.esc]);
    const o = { k: c ? "ok" : b.esc };
    console.log(o.k); puts(o.k!);
    const f = (x: boolean) => x ? "ar" : G;
    console.log(f(true)); console.log(f(false)); puts(f(true)!);
    return 0;
}
`, { 'lib.tsn': lib });
        assert.deepStrictEqual(out.trimEnd().split('\n'), [
            'on',
            'on',
            'x',
            'lit',
            'anystr',
            'anystr',
            'q',
            'anystr',
            'anystr2',
            'lit2',
            'd',
            'anystr2',
            'q',
            'unk',
            'bx',
            'bx',
            'none',
            'modk',
            'modk',
            'glob',
            'glob',
            'nn',
            'undefined',
            'ab',
            '5',
            'ae',
            'r',
            's',
            "[ 'in', 'bx' ]",
            'ok',
            'ok',
            'ar',
            'glob',
            'ar',
        ]);
    });
});
