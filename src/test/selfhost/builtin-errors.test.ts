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

    it('the other standard error classes are there the same way', () =>
    {
        const names = ['RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError'];
        const out = runProgram(`
export function main(): i32
{
${names.map(name => `    try { throw new ${name}("m"); }
    catch (e) { console.log(e instanceof ${name}, e instanceof Error, e instanceof TypeError, e.message); }`).join('\n')}
    return 0 as i32;
}
`);
        assert.equal(out, 'true true false m\n'.repeat(names.length));
    });

    it('`AggregateError` and `SuppressedError` keep the errors they are given', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';
export function main(): i32 { run(); return 0 as i32; }
`, {
            'lib.js': `
export function run() {
    var all = new AggregateError([new RangeError("a")], "several");
    console.log(all instanceof Error, all.message, all.errors.length, all.errors[0].message);
    var both = new SuppressedError(new Error("b"), new Error("c"), "two");
    console.log(both instanceof Error, both.message, both.error.message, both.suppressed.message);
}
`});
        assert.equal(out, 'true several 1 a\ntrue two b c\n');
    });
});
