import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';

describe('a Map seen as a plain object', () =>
{
    // what stops the self-compiled compiler: `value` unwraps the collection on its way into `Record`, and the bare pointer is written back
    it('is still a Map once written back where it was, and once cast back to Map', () =>
    {
        assert.strictEqual(runProgram(`
type Node = Record<string, unknown>;
function isNode(value: unknown): value is Node { return typeof value === 'object' && value !== null; }
function visit(node: Node): Node { return node; }
function isMap(value: unknown): value is Map<string, number> { return true; }
function take(map: Map<string, number>): void { console.log(map.size, map.get('length')); }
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
    const node = holder.properties as Node;
    const map = node as unknown as Map<string, number>;
    console.log(map.get('length'), map.size);
    console.log((node as unknown as Map<string, number> | undefined)!.size);
    if (isMap(node))
    {
        console.log(node.size, node.get('length'));
        take(node);
    }
    const box: { node: Node } = { node };
    if (isMap(box.node))
        console.log(box.node.size, box.node.get('length'));
    return 0 as i32;
}
`), '1 1\n1 1\n1\n1 1\n1 1\n1 1\n');
    });
});
