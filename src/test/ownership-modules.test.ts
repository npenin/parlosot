/**
 * Ownership across modules (OwnershipExtension, stage 7a): owned classes and functions imported from another module are
 * followed like local ones.
 * Run with: pnpm build && node --enable-source-maps --test dist/test/ownership-modules.test.js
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
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-modules-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const library = `import { puts } from 'std:libc';
export owned native class Job
{
    n: i32;
    constructor(n: i32) { this.n = n; }
    public add(): void { this.n = this.n + (1 as i32); }
    public get(): i32 { return this.n; }
    public drop(): void { puts("dropped"); }
}
export owned native class Holder
{
    job: Job;
    constructor(job: Job) { this.job = job; }
}
export owned function make(n: i32): Job { return new Job(n); }
export owned function eat(job: Job): i32 { return job.get(); }
export owned function look(job: borrow readonly Job): i32 { return job.get(); }
export owned function view(job: borrow readonly Job): borrow readonly Job { return borrow readonly job; }
`;

function rejects(source: string, message: RegExp): void
{
    fs.writeFileSync(path.join(dir, 'lib.tsn'), library);
    const input = path.join(dir, 'main.tsn');
    fs.writeFileSync(input, source);
    const result = spawnSync(process.execPath, [cli, input, '-o', path.join(dir, 'out.ll')], { encoding: 'utf8', cwd: repoRoot });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    assert.ok(result.status !== 0, 'expected a compile error');
    assert.match(output, message);
}

const owned = (body: string, imports = 'Job, make, eat, look, view') => `import { puts } from 'std:libc';
import { ${imports} } from './lib.js';
export owned function main(): i32
{
${body}
    return 0 as i32;
}
`;

const run = (body: string, imports?: string) => runProgram(owned(body, imports), { 'lib.tsn': library }).trim().split('\n');

describe('ownership across modules', () =>
{
    it('rejects the use of an imported instance after it was moved', () =>
    {
        rejects(owned(`    let a = new Job(1 as i32);
    let b = move a;
    a.get();`), /moved/);
    });

    it('rejects the use after it was given to an imported function', () =>
    {
        rejects(owned(`    let a = make(1 as i32);
    eat(move a);
    a.get();`), /moved/);
    });

    it('rejects a change of the owner while an imported function’s borrow is used', () =>
    {
        rejects(owned(`    let a = new Job(1 as i32);
    let v = view(borrow readonly a);
    a.add();
    v.get();`), /borrow/);
    });

    it('destroys an imported instance once: at scope end, or in the function it was given to', () =>
    {
        assert.deepEqual(run(`    let a = new Job(1 as i32);
    let b = make(2 as i32);
    look(borrow readonly a);
    eat(move b);
    puts("end");`), ['dropped', 'end', 'dropped']);
    });

    it('destroys the owned field of an imported class', () =>
    {
        assert.deepEqual(run(`    let job = new Job(1 as i32);
    let h = new Holder(move job);
    puts("end");`, 'Job, Holder'), ['end', 'dropped']);
    });

    it('destroys an imported class that is a field of a local one', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
import { Job } from './lib.js';
owned native class Wrapper
{
    job: Job;
    constructor() { this.job = new Job(1 as i32); }
}
export owned function main(): i32
{
    let w = new Wrapper();
    puts("end");
    return 0 as i32;
}
`, { 'lib.tsn': library });
        assert.deepEqual(out.trim().split('\n'), ['end', 'dropped']);
    });

    it('follows a class and a function passed on by another module', () =>
    {
        const files = { 'lib.tsn': library, 'mid.tsn': `export * from './lib.js';\n` };
        const out = runProgram(`import { puts } from 'std:libc';
import * as all from './mid.js';
import { make } from './mid.js';
export owned function main(): i32
{
    let a = make(1 as i32);
    let b = move a;
    puts("end");
    return 0 as i32;
}
`, files);
        assert.deepEqual(out.trim().split('\n'), ['end', 'dropped']);
    });

    it('follows an imported owned class under another name', () =>
    {
        rejects(`import { Job as Task } from './lib.js';
export owned function main(): i32
{
    let a = new Task(1 as i32);
    let b = move a;
    return a.get();
}
`, /moved/);
    });

    it('keeps code that is not owned away from imported owned code', () =>
    {
        rejects(`import { Job, make } from './lib.js';
function main(): i32 { let a = new Job(1 as i32); return 0 as i32; }
`, /only owned code/);
        rejects(`import { make } from './lib.js';
function main(): i32 { make(1 as i32); return 0 as i32; }
`, /only owned code/);
    });
});
