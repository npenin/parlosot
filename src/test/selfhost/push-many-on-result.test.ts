/**
 * `push` with several arguments on an array a method returned (`map`, `slice`): the arguments are gathered into the rest array.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/push-many-on-result.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const program = (body: string): string => `
import { puts } from 'std:libc';
export function main(): i32
{
    const list: string[] = ['a'];
    ${body}
    return 0 as i32;
}
`;

describe('rest arguments of a method of an array a method returned', () =>
{
    const check = (name: string, body: string, expected: string): void =>
    {
        it(name, () => assert.strictEqual(runProgram(program(body)).trim(), expected));
    };

    check('`push` on the result of `map`', `
    const result = list.map(v => v);
    result.push('d', 'e');
    puts(result.join(''));`, 'ade');

    check('`push` on the result of `slice`, `filter` and `concat`', `
    for (const result of [list.slice(), list.filter(v => true), list.concat()])
    {
        result.push('d', 'e');
        puts(result.join(''));
    }`, 'ade\nade\nade');

    check('spread into `push` on a result', `
    const result = list.map(v => v);
    result.push(...['b', 'c'], 'd');
    puts(result.join(''));`, 'abcd');

    check('`unshift`, `splice` and `concat` take several too', `
    const result = list.slice();
    result.unshift('y', 'z');
    result.splice(1, 0, 'm', 'n');
    puts(result.join(''));
    puts(result.concat(['b'], ['c']).join(''));`, 'ymnza\nymnzabc');
});
