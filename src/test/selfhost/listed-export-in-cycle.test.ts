/** `function f() {} export { f }`: a module of an import cycle may ask for `f` before the module that lists it is typed. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** `a` lists `shape` as `list` says, and `b`, which `a` imports, uses it as `used` */
const run = (list: string, used: string, declaration = 'function shape(n: number): { arity: number } { return { arity: n }; }'): string => runProgram(
    `import { a } from './a.js';\nexport function main(): i32 { console.log(a(3)); return 0 as i32; }\n`, {
        'a.ts': `import { b } from './b.js';\n${declaration}\nexport function a(n: number): number { return b(n); }\nexport { ${list} };\n`,
        'b.ts': `import { ${used} } from './a.js';\nexport function b(n: number): number { return ${used}(n).arity + 1; }\n`,
    }, 'main.ts').trim();

describe('a module of an import cycle uses what another one exports in a list', () =>
{
    it('a function, by its name or another one', () =>
    {
        assert.equal(run('shape', 'shape'), '4');
        assert.equal(run('shape as made', 'made'), '4');
    });

    it('a variable that holds a function, by its name or another one', () =>
    {
        const variable = 'const shape = (n: number): { arity: number } => ({ arity: n });';
        assert.equal(run('shape', 'shape', variable), '4');
        assert.equal(run('shape as made', 'made', variable), '4');
    });
});
