/**
 * `barrel` re-exports `first`, which leads to `user`, which imports from `barrel` again: `user` asks for what `leaf` declares before
 * `leaf` is parsed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const main = `import { first } from './barrel.js';\nexport function main(): i32 { console.log(first(3)); return 0 as i32; }\n`;
const own = 'export function own(n: number): number { return n + 1; }\n';
const leaf = 'export function shape(n: number): { arity: number } | undefined { return n ? { arity: 10 } : undefined; }\n';

/** what the program prints; `files` are the modules that differ from the usual ones */
const run = (reexport: string, files: Record<string, string> = {}): string => runProgram(main, {
    'barrel.ts': `export { first } from './first.js';\n${reexport}\n${own}`,
    'first.ts': `import { user } from './user.js';\nexport function first(n: number): number { return user(n); }\n`,
    'user.ts': `import { shape, own } from './barrel.js';\nexport function user(n: number): number { const s = shape(n); return own(n) + (s ? s.arity : 0); }\n`,
    'leaf.ts': leaf,
    ...files,
}, 'main.ts').trim();

describe('a module of an import cycle uses what another one re-exports', () =>
{
    it('by its name, by another name, with `*`, or imported then exported', () =>
    {
        assert.equal(run(`export { shape } from './leaf.js';`), '14');
        assert.equal(run(`export { made as shape } from './leaf.js';`, { 'leaf.ts': leaf.replace('shape', 'made') }), '14');
        assert.equal(run(`export * from './leaf.js';`), '14');
        assert.equal(run(`import { shape } from './leaf.js';\nexport { shape };`), '14');
    });

    it('through a second module that re-exports it', () =>
    {
        assert.equal(run(`export { shape } from './leaf.js';`, { 'leaf.ts': `export { shape } from './deep.js';\n`, 'deep.ts': leaf }), '14');
        assert.equal(run(`export { made as shape } from './leaf.js';`, { 'leaf.ts': `import { shape as inner } from './deep.js';\nexport { inner as made };\n`, 'deep.ts': leaf }), '14');
    });

    it('as a value, or as a class', () =>
    {
        assert.equal(run(`export { shape } from './leaf.js';`,
            { 'user.ts': `import { shape, own } from './barrel.js';\nexport function user(n: number): number { const f = shape; const s = f(n); return own(n) + (s ? s.arity : 0); }\n` }), '14');
        assert.equal(run(`export { Shape } from './leaf.js';`, {
            'leaf.ts': 'export class Shape { arity = 10; }\n',
            'user.ts': `import { Shape, own } from './barrel.js';\nexport function user(n: number): number { return own(n) + new Shape().arity; }\n`,
            // (the class of the same name declared first keeps the name: the re-exported one is renamed)
            'first.ts': `import { user } from './user.js';\nclass Shape { arity = 1; }\nexport function first(n: number): number { return user(n) + new Shape().arity - 1; }\n`,
        }), '14');
    });
});
