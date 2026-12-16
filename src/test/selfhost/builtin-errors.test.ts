import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('the built-in error classes', () =>
{
    it('`new TypeError()` is typed without an import, and is an Error', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    try { throw new TypeError("bad"); }
    catch (e) { console.log(e instanceof TypeError, e instanceof Error, e.message); }
    const made = new TypeError("made");
    console.log(made.message);
    return 0 as i32;
}
`);
        assert.equal(out, 'true true bad\nmade\n');
    });

    it('... in plain JavaScript too', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';
export function main(): i32 { run(); return 0 as i32; }
`, {
            'lib.js': `
export function run() {
    try { throw new TypeError("js"); }
    catch (e) { console.log(e instanceof TypeError, e.message); }
}
`});
        assert.equal(out, 'true js\n');
    });
});
