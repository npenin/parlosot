import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a static and an instance method with the same name', () =>
{
    it('are two different functions', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
class Reader
{
    base: number = 10;
    static parse(text: string, extra?: number): number { return text.length + (extra ?? 0); }
    parse(text: string): number { return Reader.parse(text, this.base) * 2; }
}
export function main(): i32
{
    const reader = new Reader();
    if (Reader.parse('abc') === 3) puts("static"); else puts("static-wrong");
    if (reader.parse('abc') === 26) puts("instance"); else puts("instance-wrong");
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'static\ninstance');
    });

    it('are told apart when one of them is inherited', () =>
    {
        const out = runProgram(`
class G { static far(): string { return "static far"; } }
class A extends G { m(): number { return 1; } far(): number { return 2; } static own(): string { return "static own"; } own(): number { return 3; } }
class B extends A { static m(): string { return "static m"; } }
export function main(): i32
{
    const held = B.own;
    console.log(B.m(), B.far(), B.own(), held());
    console.log(new B().m(), new B().far(), new B().own());
    return 0 as i32;
}
`);
        assert.strictEqual(out, 'static m static far static own static own\n1 2 3\n');
    });
});
