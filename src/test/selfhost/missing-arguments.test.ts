import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** expressions of plain JavaScript; each must print what Node prints */
const cases = [
    `'xundefined'.indexOf()`,
    `'xundefined'.indexOf(undefined)`,
    `''.indexOf()`,
    `'undefinedx'.lastIndexOf()`,
    `'aundefined'.includes()`,
    `'undefined!'.startsWith()`,
    `'!undefined'.endsWith()`,
    `'aundefinedb'.replace()`,
    `'abc'.replace('b')`,
    `'aundefinedundefined'.replaceAll()`,
    `'abc'.split().length`,
    `'ab'.concat()`,
    `'ab'.concat(undefined)`,
    `'ab'.padStart()`,
    `'ab'.padStart(4)`,
    `'ab'.padEnd()`,
    `'ab'.padEnd(4)`,
    `'ab'.padEnd(4, undefined)`,
    `'ab'.repeat()`,
    `'ab'.charAt()`,
    `'ab'.charCodeAt()`,
    `'ab'.codePointAt()`,
    `'ab'.at()`,
    `'ab'.slice()`,
    `'ab'.substring()`,
    `new RegExp().source`,
    `new RegExp(undefined).source`,
    `new RegExp(undefined, undefined).flags`,
    `new RegExp('a', undefined).test('a')`,
    `new RegExp().test('abc')`,
    `/undefined/.test()`,
    `/undefined/.test(undefined)`,
    `/def/.exec()[0]`,
    `!/x/.exec()`,
    `'abc'.charAt(-1)`,
    `'abc'.padStart(5)`,
    `parseInt()`,
    `parseFloat()`,
    `'aundefined'.match(/undefined/)[0]`,
];

const header = `import { puts } from 'std:libc';\n`;

describe('arguments left out in .js are `undefined`', () =>
{
    it('string and RegExp methods behave as in JavaScript', () =>
    {
        const body = cases.map(expression => `    puts('' + ${expression});`).join('\n');
        const out = runProgram(`import { run } from './lib.js';\nexport function main(): i32\n{\n    run();\n    return 0 as i32;\n}\n`,
            { 'lib.js': `${header}export function run() {\n${body}\n}\n` });
        const expected = cases.map(expression => String((0, eval)(`'' + ${expression}`)));
        assert.deepEqual(out.replace(/\n$/, '').split('\n'), expected);
    });
});

describe('a required method argument left out in .tsn is an error', () =>
{
    const rejected: [string, string][] = [
        ['a string method', `puts('' + 'abc'.indexOf());`],
        ['a RegExp method', `puts('' + new RegExp('a').test());`],
        ['a method of a class', `new C().m();`],
        ['the second argument', `new C().two('a');`],
        ['a static method', `C.s();`],
    ];
    const classes = `class C\n{\n    m(a: string): void { puts(a); }\n    two(a: string, b: string): void { puts(a + b); }\n    static s(a: number): void { puts('' + a); }\n`
        + `    opt(a?: string): void { puts('' + a); }\n    def(a: string = 'd'): void { puts(a); }\n    rest(...a: string[]): void { puts('' + a.length); }\n}\n`;

    for (const [name, call] of rejected)
    {
        it(name, () =>
        {
            assert.throws(() => runProgram(`${header}${classes}export function main(): i32\n{\n    ${call}\n    return 0 as i32;\n}\n`), /Missing argument/);
        });
    }

    it('optional, defaulted and rest parameters may be left out', () =>
    {
        const out = runProgram(`${header}${classes}export function main(): i32\n{\n    const c = new C();\n    c.opt();\n    c.def();\n    c.rest();\n    return 0 as i32;\n}\n`);
        assert.deepEqual(out.trim().split('\n'), ['undefined', 'd', '0']);
    });
});
