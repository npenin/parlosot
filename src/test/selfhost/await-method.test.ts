import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('await of a method natively', () =>
{
    it('gives the value the type the method writes', () =>
    {
        const out = runProgram(`interface Result { success: boolean }
interface Loader { load(name: string): Promise<Result[]> }
class Impl implements Loader
{
    async load(name: string): Promise<Result[]> { return [{ success: name === 'a' }]; }
}
async function run(loader: Loader, impl: Impl): Promise<void>
{
    const results = await loader.load('a');
    for (const result of results)
        console.log(result.success);
    const others = await impl.load('b');
    for (const result of others)
        console.log(result.success);
}
export function main(): i32
{
    run(new Impl(), new Impl());
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'true\nfalse');
    });
});
