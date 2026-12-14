import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('calls the self-compiled compiler makes', () =>
{
    it('`a?.b!(x)` calls nothing when `a` is absent', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
interface Op { name: string; before?: (n: number) => void }
function run(operators: Op[]): void
{
    operators.find(op => !!op.before)?.before!(3);
    puts('after');
}
export function main(): i32
{
    run([{ name: 'a' }]);
    run([{ name: 'b', before: (n: number) => puts('called ' + n) }]);
    return 0 as i32;
}
`).trim(), 'after\ncalled 3\nafter'));

    it('a string map in a module that has a number map too', () => assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
import { resolve, numbers } from './leaf';
export function main(): i32
{
    numbers.set(1, 2);
    resolve('/a');
    const again: string = resolve('/a');
    puts(again + again.length + again[0]! + numbers.get(1));
    return 0 as i32;
}
`, {
        'leaf.ts': `
export const numbers = new Map<number, number>();
const cache = new Map<string, string>();
export function resolve(key: string): string
{
    const known = cache.get(key);
    if (known !== undefined)
        return known;
    cache.set(key, key + '/x');
    return key + '/x';
}
`
    }).trim(), '/a/x4/2'));
});
