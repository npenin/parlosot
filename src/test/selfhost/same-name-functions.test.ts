import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// 13b bug 6: a function has a symbol of its own in the linked program: two modules may export `helper`
describe('functions with the same name in two modules', () =>
{
    it('each keeps its own body, also when called inside its module and imported with an alias', () =>
    {
        const out = runProgram(`
import { helper, twice } from './a.js';
import { helper as other, twice as twiceB } from './b.js';

export function main(): i32
{
    console.log(helper() + other() * 10);
    console.log(twice() + ':' + twiceB());
    return 0 as i32;
}
`, {
            'a.tsn': `export function helper(): number { return 1; }\nexport function twice(): number { return helper() * 2; }\n`,
            'b.tsn': `export function helper(): number { return 2; }\nexport function twice(): number { return helper() * 2; }\n`,
        });
        assert.equal(out, '21\n2:4\n');
    });

    it('is found through a barrel (`export * from`, `export { x } from`)', () =>
    {
        const out = runProgram(`
import { helper, other } from './index.js';

export function main(): i32
{
    console.log(helper() + other());
    return 0 as i32;
}
`, {
            'a.tsn': `export function helper(): number { return 1; }\n`,
            'b.tsn': `export function helper(): number { return 20; }\n`,
            'index.tsn': `export * from './a.js';\nexport { helper as other } from './b.js';\n`,
        });
        assert.equal(out, '21\n');
    });
});
