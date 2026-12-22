/**
 * A class inferred early, because a class above it mentions it, reads the members of a class declared between the two: they have the types
 * they are declared with. In a runtime module (a `.tsn` file of an `ecmascript-base` directory) they used to be `any`, with no error: the
 * code then loaded a boxed value from a field that holds a raw `u32`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/class-order-inference.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const program = (mention: string) => `'use native';
import { printf } from 'std:libc';

let hook: (value: u32) => u32;

class First
{
    static start(): void
    {
        ${mention}
    }
}

class Cache
{
    kind: u32;
    epoch: u32;
}

type Remembered = Cache;

class Owner
{
    static ask(value: u32): u32 { return value; }

    static read(memory: ptr): u32
    {
        const remembered = memory as Cache;
        const kind = remembered.kind;
        return kind === (1 as u32) ? remembered.epoch : 0 as u32;
    }

    static readAlias(memory: ptr): u32
    {
        const remembered = memory as Remembered;
        const kind = remembered.kind;
        return kind === (1 as u32) ? remembered.epoch : 0 as u32;
    }
}

export function check(): void
{
    First.start();
    const cache = new Cache();
    cache.kind = 1 as u32;
    cache.epoch = 7 as u32;
    printf("%d %d\\n", Owner.read(cache as ptr), Owner.readAlias(cache as ptr));
}
`;

const main = (from: string) => `'use native';
import { check } from '${from}';
export function main(): i32
{
    check();
    return 0 as i32;
}
`;

const mentions = {
    'in a closure': 'hook = (value: u32): u32 => Owner.ask(value);',
    'in a call': 'Owner.ask(1 as u32);',
    'nowhere': '',
};

describe('the members of a class declared after the first mention of the class that reads them', () =>
{
    for (const [where, mention] of Object.entries(mentions))
    {
        it(`are typed in a runtime module (mention ${where})`, () =>
        {
            assert.strictEqual(runProgram(main('./ecmascript-base/order.js'), { 'ecmascript-base/order.tsn': program(mention) }).trim(), '7 7');
        });

        it(`are typed in a program's module (mention ${where})`, () =>
        {
            assert.strictEqual(runProgram(main('./order.js'), { 'order.tsn': program(mention) }).trim(), '7 7');
        });
    }
});
