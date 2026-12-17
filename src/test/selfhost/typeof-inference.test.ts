import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** what a type is once `typeof` and `keyof` have been taken into account */
describe('types read through typeof and keyof', () =>
{
    it('`keyof typeof table` is a string', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';\nconst table = { 'std:a': 1, 'std:bb': 2 };\ntype Name = keyof typeof table;\nfunction length(name: Name): i32 { return name.length as i32; }\nexport function main(): i32 { puts('' + length('std:bb') + '\\n'); return 0 as i32; }\n`);
        assert.equal(out, '6\n');
    });
});
