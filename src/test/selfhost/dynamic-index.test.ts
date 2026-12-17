import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** runs `body` as the plain JavaScript module `lib.js`, which exports `run()` */
function runJavaScript(body: string): string
{
    return runProgram(`
import { run } from './lib.js';
export function main(): i32 { run(); return 0 as i32; }
`, { 'lib.js': body }).trim();
}

describe('indexing a value with a key known only at run time', () =>
{
    it('reads array elements and characters with a `var` index', () =>
    {
        const out = runJavaScript(`
export function run() {
    var a = [10, 20, 30];
    for (var i = 0; i < a.length; i++) console.log(a[i]);
    var j; j = 2; console.log(a[j]);
    let m; m = 1; console.log(a[m]);
    var u = a[j]; console.log(u);
    var s = 'xyz'; var k = 1; console.log(s[k]);
    var key = 'length'; console.log(a[key], s[key]);
    var text = '2'; console.log(a[text]);
    var out = 3; console.log(a[out]);
    var neg = -1; console.log(a[neg]);
    var half = 0.5; console.log(a[half]);
    var i32 = [[1, 2], [3, 4]]; var x = 1, y = 0; console.log(i32[x][y]);
}
`);
        assert.strictEqual(out, ['10', '20', '30', '30', '20', '30', 'y', '3 3', '30', 'undefined', 'undefined', 'undefined', '3'].join('\n'));
    });

    it('reads the properties of a plain object with a number or a string key', () =>
    {
        const out = runJavaScript(`
export function run() {
    var o = {'1': 'one', name: 'n'};
    var i = 1; console.log(o[i]);
    let k = 1; console.log(o[k]);
    console.log(o[1]);
    var n = 'name'; console.log(o[n]);
}
`);
        assert.strictEqual(out, ['one', 'one', 'one', 'n'].join('\n'));
    });

    it('writes array elements', () =>
    {
        const out = runJavaScript(`
export function run() {
    var a = [10, 20, 30];
    var i = 1;
    a[i] = 99; console.log(a[1]);
    a[0] = 5; console.log(a[0]);
    let k = 2; a[k] = 7; console.log(a[2]);
    a[i] += 1; console.log(a[i]);
    a[i]++; console.log(a[i]);
    var n = a.length; a[n] = 40; console.log(a.length, a[3]);
    var gap = 6; a[gap] = 1; console.log(a.length, a[5], a[6]);
    for (var j = 0; j < 3; j++) a[j] = j * 2;
    console.log(a[0], a[1], a[2]);
    var o = {}; var key = 3; o[key] = 'three'; console.log(o['3']);
}
`);
        assert.strictEqual(out, ['99', '5', '7', '100', '101', '4 40', '7 undefined 1', '0 2 4', 'three'].join('\n'));
    });

    it('indexes parameters and captured variables', () =>
    {
        const out = runJavaScript(`
function at(list, at) { var i = at; return list[i]; }
export function run() {
    var a = [1, 2, 3];
    var i = 2;
    var f = function () { a[i] = a[i] + 1; return a[i]; };
    console.log(f());
    console.log(at(a, 1));
    console.log(at('ab', 1));
    var fns = [function () { return 'called'; }];
    var z = 0; console.log(fns[z]());
}
`);
        assert.strictEqual(out, ['4', '2', 'b', 'called'].join('\n'));
    });

    it('indexes an `any` array with an `any` key in .tsn', () =>
    {
        const out = runProgram(`
export function main(): i32
{
    const a: any = [1, 2, 3];
    let i: any = 1;
    a[i] = 8;
    console.log(a[i]);
    return 0 as i32;
}
`).trim();
        assert.strictEqual(out, '8');
    });
});
