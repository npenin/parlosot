/**
 * A property of a class instance read by a key only known at run time, in plain JavaScript.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/computed-key-on-instance.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a computed key on a class instance in JavaScript', () =>
{
    it('reads a field, a method, an inherited member, a missing one and one added by such a key', () =>
        assert.equal(runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `
class A { x = 1; twice() { return this.x * 2; } }
class B extends A { y = "b"; }
export function run() {
    const b = new B();
    for (const key of ["x", "y", "none"])
        console.log(key, b[key]);
    const name = "tw" + "ice";
    console.log(typeof b[name], b[name] === A.prototype.twice);
    b["z" + 1] = 5;
    console.log(b["z" + 1]);
}
` }), 'x 1\ny b\nnone undefined\nfunction true\n5\n'));
});
