import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';

describe('a Map seen as a plain object', () =>
{
    // what stops the self-compiled compiler: `value` unwraps the collection on its way into `Record`, and the bare pointer is written back
    it('is still a Map once written back where it was', { todo: 'a plain object type cannot hold the wrapper of a collection' }, () =>
    {
        assert.strictEqual(runProgram(`
type Node = Record<string, unknown>;
function isNode(value: unknown): value is Node { return typeof value === 'object' && value !== null; }
function visit(node: Node): Node { return node; }
function walk(node: Node): void
{
    for (const [key, value] of Object.entries(node))
        if (isNode(value))
            node[key] = visit(value);
}
export function main(): i32
{
    const holder: any = { properties: new Map<string, number>([['length', 1]]) };
    walk(holder as Node);
    console.log(holder.properties.get('length'), holder.properties.size);
    return 0 as i32;
}
`), '1 1\\n');
    });
});
