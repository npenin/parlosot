import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('compound assignment on values only known at run time', () =>
{
    it('`a op= b` does what `a = a op b` does', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    let a: any = "";
    let p: any = 1;
    a += p;
    a += p;
    let n: any = 10;
    n -= p;
    n *= 3;
    let t = "t";
    t += p;
    console.log(a, n, t);
    return 0 as i32;
}
`);
        assert.equal(out, '11 27 t1\n');
    });

    it('... in plain JavaScript, with a `for-in` key and a property as the target', () =>
    {
        const out = runProgram(`
import { run } from './lib.js';
export function main(): i32 { run(); return 0 as i32; }
`, {
            'lib.js': `
export function run() {
    var keys = "";
    var o = { a: 1, b: 2 };
    for (var k in o) keys += k;
    var x = 2; var y; y = 3; x *= y; x += y;
    o.a += y;
    console.log(keys, x, o.a);
}
`});
        assert.equal(out, 'ab 9 4\n');
    });
});
