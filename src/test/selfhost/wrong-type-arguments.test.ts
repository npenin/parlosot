import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const header = `import { puts } from 'std:libc';\n`;

/** expressions of plain JavaScript passing something else where a string is taken; each must print what Node prints */
const cases = [
    `'a1'.indexOf(1)`,
    `(function (n) { return 'a1.5'.indexOf(n); })(1.5)`,
    `'atrue'.includes(true)`,
    `'anull'.indexOf(null)`,
    `'x[object Object]'.indexOf({})`,
    `'ab'.concat(1, true)`,
    `'a1b'.replace(1, 2)`,
    `'a1b1'.split(1).length`,
    `new RegExp(1.5).source`,
    `new RegExp('a', undefined).source`,
    `/1/.test(12)`,
    `/1/.exec(12)[0]`,
    `parseInt(12.7)`,
    `parseInt()`,
    `parseInt(undefined)`,
    `parseFloat()`,
    `JSON.parse(-0)`,
    `JSON.parse(true)`,
];

describe('a value that is not a string, passed where one is taken', () =>
{
    it('is converted to a string in .js, as JavaScript does', () =>
    {
        const body = cases.map(expression => `    puts('' + ${expression});`).join('\n');
        const out = runProgram(`import { run } from './lib.js';\nexport function main(): i32\n{\n    run();\n    return 0 as i32;\n}\n`,
            { 'lib.js': `${header}export function run() {\n${body}\n}\n` });
        const expected = cases.map(expression => String((0, eval)(`'' + ${expression}`)));
        assert.deepEqual(out.replace(/\n$/, '').split('\n'), expected);
    });

    it('a symbol throws a TypeError in .js', () =>
    {
        const out = runProgram(`import { run } from './lib.js';\nexport function main(): i32\n{\n    run();\n    return 0 as i32;\n}\n`,
            { 'lib.js': `${header}export function run() {\n    var s = Symbol();\n    try { ''.includes(s); puts('no'); } catch (e) { puts('' + (e instanceof TypeError)); }\n}\n` });
        assert.equal(out.trim(), 'true');
    });
});
