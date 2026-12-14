import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const program = (body: string, extra = ''): string => `import { puts } from 'std:libc';\n${extra}\nexport function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`;

describe('Map / Set (runtime)', () =>
{
    it('Map<string, class>: set, get, has, size, overwrite', () =>
    {
        const out = runProgram(program(`
    const m = new Map<string, P>();
    const a = new P(); a.v = 1;
    const b = new P(); b.v = 2;
    m.set("a", a);
    m.set("b", b);
    m.set("a", b);
    puts(m.size.toString());
    puts(m.get("a").v.toString());
    if (m.has("b")) puts("has b");
    if (m.has("zz")) puts("has zz");`, 'class P { v: number = 0; }'));
        assert.equal(out, '2\n2\nhas b\n');
    });

    it('string keys compare by content, not identity', () =>
    {
        const out = runProgram(program(`
    const m = new Map<string, number>();
    const k1: string = "ab" + "c";
    const k2: string = "a" + "bc";
    m.set(k1, 5);
    if (m.has(k2)) puts("same");
    puts(m.get(k2).toString());`));
        assert.equal(out, 'same\n5\n');
    });

    it('a miss on a pointer-valued map is undefined', () =>
    {
        const out = runProgram(program(`
    const m = new Map<string, P>();
    const p = m.get("nope");
    if (!p)
        puts("missing");`, 'class P { v: number = 0; }'));
        assert.equal(out, 'missing\n');
    });

    it('delete and clear', () =>
    {
        const out = runProgram(program(`
    const m = new Map<string, number>();
    m.set("a", 1);
    m.set("b", 2);
    m.set("c", 3);
    if (m.delete("b")) puts("deleted");
    if (m.delete("b")) puts("deleted again");
    puts(m.size.toString());
    puts(m.get("c").toString());
    m.clear();
    puts(m.size.toString());`));
        assert.equal(out, 'deleted\n2\n3\n0\n');
    });

    it('number keys and values', () =>
    {
        const out = runProgram(program(`
    const m = new Map<number, number>();
    m.set(10, 100);
    m.set(20, 200);
    puts(m.get(20).toString());
    if (m.has(10)) puts("has 10");
    if (m.has(11)) puts("has 11");`));
        assert.equal(out, '200\nhas 10\n');
    });

    it('keys() and values() walk in insertion order', () =>
    {
        const out = runProgram(program(`
    const m = new Map<string, number>();
    m.set("x", 1);
    m.set("y", 2);
    const ks = [...m.keys()];
    const vs = [...m.values()];
    puts(ks[0]);
    puts(ks[1]);
    puts(vs[1].toString());
    puts(ks.length.toString());`));
        assert.equal(out, 'x\ny\n2\n2\n');
    });

    it('Set<string>: add, has, delete, size, values', () =>
    {
        const out = runProgram(program(`
    const s = new Set<string>();
    s.add("x");
    s.add("y");
    s.add("x");
    puts(s.size.toString());
    if (s.has("y")) puts("has y");
    s.delete("x");
    puts(s.size.toString());
    puts([...s.values()][0]);`));
        assert.equal(out, '2\nhas y\n1\ny\n');
    });

    it('Set of objects uses identity', () =>
    {
        const out = runProgram(program(`
    const s = new Set<P>();
    const a = new P();
    s.add(a);
    s.add(a);
    s.add(new P());
    puts(s.size.toString());
    if (s.has(a)) puts("has a");`, 'class P { v: number = 0; }'));
        assert.equal(out, '2\nhas a\n');
    });
});
