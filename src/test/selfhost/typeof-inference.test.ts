import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** what a type is once `typeof` and `keyof` have been taken into account */
describe('types read through typeof and keyof', () =>
{
    it('`keyof typeof table` is a string', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';\nconst table = { 'std:a': 1, 'std:bb': 2 };\ntype Name = keyof typeof table;\nfunction length(name: Name): i32 { return name.length as i32; }\nexport function main(): i32 { puts('' + length('std:bb') + '\\n'); return 0 as i32; }\n`);
        assert.equal(out.trimEnd(), '6');
    });

    it('a variable assigned in a guard keeps the guarded type after it', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';\ninterface Named { size: number; }\nfunction twice(value: number | Named): number { if (typeof value !== 'number') value = value.size; return value * 2; }\nexport function main(): i32 { puts('' + (twice(2) + twice({ size: 3 })) + '\\n'); return 0 as i32; }\n`);
        assert.equal(out.trimEnd(), '10');
    });

    it('`typeof` narrows a property declared with an imported generic alias', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';\nimport type { Param } from './b.js';\nfunction length(param: Param<i32>): i32 { if (typeof param.name !== 'string') return 0 as i32; return param.name.length as i32; }\nexport function main(): i32 { puts('' + length({ name: 'abc' }) + '\\n'); return 0 as i32; }\n`, {
            'a.ts': `export class NewExpression<T> { x: i32 = 1; }\n`,
            'b.ts': `import type { NewExpression } from './a.js';\nexport type Target<T> = string | NewExpression<T>;\nexport interface Param<T> { readonly name: Target<T>; }\n`,
        });
        assert.equal(out.trimEnd(), '3');
    });

    it('`typeof` narrows a property inherited through several interfaces', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';\nimport type { Decl } from './b.js';\nfunction length(statement: Decl<i32>): i32 { for (const param of statement.parameters ?? []) { if (param?.name) { if (typeof param.name !== 'string') return 0 as i32; return param.name.length as i32; } } return 7 as i32; }\nexport function main(): i32 { puts('' + length({ name: 'x', x: 1 as i32, parameters: [] }) + '\\n'); return 0 as i32; }\n`, {
            'a.ts': `export class NewExpression<T> { x: i32 = 1; }\n`,
            'b.ts': `import type { NewExpression } from './a.js';\nexport type Target<T> = string | NewExpression<T>;\nexport interface Node<T> { readonly name: Target<T>; }\nexport interface Extra { get type(): string; }\nexport interface Param<T> extends Node<T>, Extra { rest?: boolean; }\nexport interface Signature<T> { readonly name: Target<T>; readonly parameters: Param<T>[]; }\nexport interface Decl<T> extends Signature<T> { x: i32; }\n`,
        });
        assert.equal(out.trimEnd(), '7');
    });
});
