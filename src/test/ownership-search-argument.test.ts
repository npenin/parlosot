/**
 * `xs.includes(o.x)` on an owning array: what is searched for is evaluated once, outside the function that compares the elements, and the checks still see it.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/ownership-search-argument.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './selfhost/run-program.js';

const program = (body: string) => `
owned native class Item { n: i32; constructor(n: i32) { this.n = n; } public drop(): void { console.log("drop", this.n); } }
owned native class Pair { left: Item; constructor(n: i32) { this.left = new Item(n); } }
export owned function main(): i32
{
    let items: Item[] = [new Item(1 as i32), new Item(2 as i32)];
    let pair = new Pair(3 as i32);
${body}
    return 0 as i32;
}
`;

describe('what an owning array is searched for', () =>
{
    it('can be a field or an element', () =>
        assert.deepEqual(runProgram(program('    console.log(items.includes(pair.left), items.indexOf(items[1]!));')).trim().split('\n').sort(), ['drop 1', 'drop 2', 'drop 3', 'false 1']));

    it('is refused once it was moved', () =>
        assert.throws(() => runProgram(program('    let gone = move pair;\n    console.log(items.includes(pair.left), gone.left.n);')), /Use of moved value 'pair'/));
});
