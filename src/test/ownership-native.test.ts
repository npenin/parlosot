/**
 * Ownership at the C boundary (OwnershipExtension, stage 7g): what an `owned native function` does with owned values.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/ownership-native.test.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './selfhost/run-program.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const cli = path.resolve(here, '../cli.js');

let dir: string;
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-native-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

// C functions of libc, declared as taking and giving owned objects
const program = (body: string) => `import { puts } from 'std:libc';
owned native class Box { n: i32; constructor(n: i32) { this.n = n; } public drop(): void { puts("dropped"); } }
owned native function memset(target: borrow Box, value: i32, size: i32): void;
owned native function bzero(target: Box, size: i32): void;
owned native function calloc(count: i32, size: i32): Box;
export owned function main(): i32
{
${body}
    return 0 as i32;
}
`;

const run = (body: string) => runProgram(program(body)).trim().split('\n');

function rejects(body: string, message: RegExp): void
{
    const input = path.join(dir, 'main.tsn');
    fs.writeFileSync(input, program(body));
    const result = spawnSync(process.execPath, [cli, input, '-o', path.join(dir, 'out.ll')], { encoding: 'utf8', cwd: repoRoot });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    assert.ok(result.status !== 0, 'expected a compile error');
    assert.match(output, message);
}

describe('ownership at the C boundary', () =>
{
    it('lends to a borrow parameter: C writes the object, which is still ours to destroy', () =>
    {
        assert.deepEqual(run(`    let box = new Box(5 as i32);
    memset(borrow box, 0 as i32, 4 as i32);
    console.log(box.n);`), ['0', 'dropped']);
    });

    it('gives a plain parameter to C: the compiler does not destroy it', () =>
    {
        assert.deepEqual(run(`    let box = new Box(6 as i32);
    bzero(move box, 4 as i32);
    puts("end");`), ['end']);
    });

    it('destroys an object C hands back', () =>
    {
        assert.deepEqual(run(`    let box = calloc(1 as i32, 4 as i32);
    console.log(box.n);`), ['0', 'dropped']);
    });

    it('rejects the use of an object given to C', () =>
    {
        rejects(`    let box = new Box(1 as i32);
    bzero(move box, 4 as i32);
    console.log(box.n);`, /moved/);
    });

    it('rejects giving C an object it was lent through a reference still in use', () =>
    {
        rejects(`    let box = new Box(1 as i32);
    let view = borrow box;
    bzero(move box, 4 as i32);
    console.log(view.n);`, /moved/);
    });
});
