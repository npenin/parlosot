import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a field initialized with `new X<..>()`, seen through an import cycle', () =>
{
    it('has that type in a module compiled before the class', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
import { Context } from './context';
export function main(): i32
{
    puts('' + new Context().run());
    return 0 as i32;
}
`, {
        'context.ts': `
import { use } from './user';
export class Context
{
    known = new Map<object, number>();
    run(): number { return use(this, {}); }
}
`,
        'user.ts': `
import type { Context } from './context';
export function use(context: Context, key: object): number
{
    context.known.set(key, 4);
    return context.known.size;
}
`
    }).trim(), '1'));
});
