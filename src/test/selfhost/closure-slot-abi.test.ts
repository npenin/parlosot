import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const program = (body: string, extra = ''): string => `import { puts } from 'std:libc';\n${extra}\nexport function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`;

// A closure is always called with slots (`i8*`), so generic code can call a lambda whose real types are `number`.
const box = `
native class Box<T>
{
    items: ECMAScriptArray<ptr>;
    constructor() { this.items = []; }
    add(v: T): void { this.items.push(v as ptr); }
    each(fn: (value: T, index: number) => void): void
    {
        for (let i = 0; i < this.items.length; i++)
            fn(this.items[i] as T, i);
    }
    mapTo<U>(fn: (value: T, index: number) => U): U[]
    {
        const out: ECMAScriptArray<ptr> = [];
        for (let i = 0; i < this.items.length; i++)
            out.push(fn(this.items[i] as T, i) as ptr);
        return out as ptr as U[];
    }
    fold<U>(start: U, fn: (acc: U, value: T) => U): U
    {
        let acc = start;
        for (let i = 0; i < this.items.length; i++)
            acc = fn(acc, this.items[i] as T);
        return acc;
    }
}`;

describe('closure slot ABI', () =>
{
    it('a generic class calls a lambda over numbers', () =>
    {
        const out = runProgram(program(`
    const b = new Box<number>();
    b.add(5);
    b.add(7);
    b.each((v, i) => { puts((v + i).toString()); });
    puts(b.fold(0, (acc, v) => acc + v * 2).toString());`, box));
        assert.equal(out, '5\n8\n24\n');
    });

    it('a generic class calls a lambda over strings and gets a string back', () =>
    {
        const out = runProgram(program(`
    const b = new Box<string>();
    b.add("a");
    b.add("b");
    puts(b.fold("", (acc, v) => acc + v + "!"));`, box));
        assert.equal(out, 'a!b!\n');
    });

    it('a generic method returning U[] keeps U once the call binds it', () =>
    {
        const out = runProgram(program(`
    const b = new Box<string>();
    b.add("a");
    b.add("b");
    const shout = b.mapTo((v, i) => v + "!");
    puts(shout[1]);
    const idx = b.mapTo((v, i) => i * 2);
    puts(idx[1] === 2 ? "two" : "bad");`, box));
        assert.equal(out, 'b!\ntwo\n');
    });
});
