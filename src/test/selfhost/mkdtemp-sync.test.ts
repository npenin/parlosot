import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runProgram } from './run-program.js';

describe('native node:fs', () =>
{
    it('makes a temporary directory, through the default import too', () =>
    {
        const made = runProgram(`import { puts } from 'std:libc';
import fs from 'node:fs';
import { existsSync } from 'node:fs';
export function main(): i32
{
    const made: string = fs.mkdtempSync('/tmp/psot-mkdtemp-test-');
    puts(made);
    if (existsSync(made))
        puts("exists");
    return 0 as i32;
}
`).trim().split('\n');
        fs.rmSync(made[0]!, { recursive: true, force: true });
        assert.match(made[0]!, /^\/tmp\/psot-mkdtemp-test-.{6}$/);
        assert.equal(made[1], 'exists');
    });
});
