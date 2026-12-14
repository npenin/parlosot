import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('node:child_process in a native program', () =>
{
    it('runs programs, captures their output and reports how they ended', () =>
    {
        const out = runProgram(`
import { spawnSync, execFileSync } from 'node:child_process';
import { puts } from 'std:libc';

function show(label: string, text: string): void
{
    const line: string = label + " [" + text + "]";
    puts(line);
}

export function main(): i32
{
    const echo = spawnSync('echo', ["it's", '$HOME'], { encoding: 'utf8' });
    const status: number = echo.status;
    const text: string = echo.stdout;
    show("echo " + status, text);
    const cat: string = execFileSync('cat', [], { input: 'from stdin' });
    show("cat", cat);
    const missing = spawnSync('no-such-program-tsn', []);
    const missingStatus: number = missing.status;
    show("missing " + missingStatus, missing.error ? "error" : "none");
    const failing = spawnSync('echo oops >&2; exit 3', [], { shell: true });
    const failed: number = failing.status;
    const errors: string = failing.stderr;
    show("failing " + failed, errors);
    spawnSync('echo hidden', [], { shell: true, stdio: ['ignore', 'ignore', 'ignore'] });
    try { execFileSync('false', []); }
    catch (e) { puts("threw"); }
    return 0 as i32;
}`);
        assert.equal(out, "echo 0 [it's $HOME\n]\ncat [from stdin]\nmissing 127 [error]\nfailing 3 [oops\n]\nthrew\n");
    });
});
