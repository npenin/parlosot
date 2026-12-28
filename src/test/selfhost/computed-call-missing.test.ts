/**
 * `o[key](args)` where the property is missing or holds no function: a TypeError, as in JavaScript, after the arguments were evaluated.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/computed-call-missing.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

/** what `calls` print: each is run in a `try`, and says which operands were evaluated, in order */
const program = (object: string, calls: string): string => `
let log: string[] = [];
function note(name: string, value: any): any { log.push(name); return value; }
function attempt(run: () => any): void
{
    log = [];
    try { const got = run(); console.log('gives', got, log.join()); }
    catch (e) { console.log(e instanceof TypeError ? 'TypeError: ' + e.message : String(e), log.join()); }
}
export function main(): i32
{
    ${object}
    const none: any = undefined, missing: string = 'zz', count: string = 'count', empty: string = 'empty', same: string = 'same';
${calls}
    return 0 as i32;
}
`;

const members = `{ count: 1, empty: null, same(x: any) { return x; } }`;
const receivers = { 'an any': `const o: any = ${members};`, 'a plain object': `const o: Record<string, any> = ${members};` };

describe('a call through a computed name that finds no function', () =>
{
    const run = (object: string, calls: string, file = 'main.ts'): string => runProgram(program(object, calls), {}, file).trimEnd();

    for (const [what, object] of Object.entries(receivers))
        for (const file of ['main.ts', 'main.tsn'])
        {
            it(`throws a TypeError after the arguments, on ${what} (${file})`, () => assert.strictEqual(run(object, `
    attempt(() => note('o', o)[note('key', missing)](note('argument', 1)));
    attempt(() => o[count](note('argument', 1)));
    attempt(() => o[empty](note('argument', 1)));
    attempt(() => note('o', o)[note('key', same)](note('argument', 7)));`, file),
            'TypeError: zz is not a function o,key,argument\nTypeError: count is not a function argument\nTypeError: empty is not a function argument\ngives 7 o,key,argument'));
        }

    for (const [what, object] of Object.entries(receivers))
    {
        it(`names a symbol key by its description, on ${what}`, () => assert.strictEqual(run(object, `
    const mine = Symbol('mine'), untyped: any = mine;
    attempt(() => o[mine](note('argument', 1)));
    attempt(() => o[untyped](note('argument', 1)));
    attempt(() => o[Symbol.match](note('argument', 1)));`),
        'TypeError: Symbol(mine) is not a function argument\nTypeError: Symbol(mine) is not a function argument\nTypeError: Symbol(Symbol.match) is not a function argument'));

        it(`gives undefined for o[key]?.() only when nothing is there, on ${what}`, () => assert.strictEqual(run(object, `
    attempt(() => o[missing]?.(note('argument', 1)));
    attempt(() => o[empty]?.(note('argument', 1)));
    attempt(() => o[count]?.(note('argument', 1)));
    attempt(() => o[same]?.(note('argument', 8)));`),
        'gives undefined \ngives undefined \nTypeError: count is not a function argument\ngives 8 argument'));

        it(`stays right in a loop and inside another call, on ${what}`, () => assert.strictEqual(run(object, `
    attempt(() => o[same](o[same](o[missing](note('argument', 1)))));
    attempt(() => o[same](o[same](note('argument', 3))));
    let caught = 0, sum = 0;
    for (let i = 0; i < 1000; i++)
    {
        try { sum += o[i % 2 ? missing : same](i) as number; }
        catch (e) { caught++; }
    }
    console.log(caught, sum);`), 'TypeError: zz is not a function argument\ngives 3 argument\n500 249500'));
    }

    it('skips o?.[key]() only when the object is absent', () => assert.strictEqual(run(receivers['an any'], `
    attempt(() => none?.[note('key', missing)](note('argument', 1)));
    attempt(() => o?.[missing](note('argument', 1)));
    attempt(() => o?.[same](note('argument', 9)));`),
    'gives undefined \nTypeError: zz is not a function argument\ngives 9 argument'));

    it('throws before the arguments when the object is undefined', () => assert.match(run(receivers['an any'], `
    attempt(() => none[missing](note('argument', 1)));`), /Cannot read properties of undefined \(reading 'zz'\) *$/));

    it('throws for an element of an array that is no function', () => assert.strictEqual(run('const o: any = [1, (x: any) => x];', `
    const first: number = 0, second: number = 1, last: number = 5;
    attempt(() => o[first](note('argument', 1)));
    attempt(() => o[second](note('argument', 4)));
    attempt(() => o[last](note('argument', 1)));`),
    'TypeError: 0 is not a function argument\ngives 4 argument\nTypeError: 5 is not a function argument'));

    it('gives the function the object as its this', () => assert.strictEqual(run('const o: any = { count: 5, read() { return this.count; } };', `
    const read: string = 'read';
    console.log(o[read](), o[read]?.(), o?.[read]());`), '5 5 5'));

    it('does the same in JavaScript', () => assert.strictEqual(runProgram(`
const o = { count: 1, same(x) { return x; } }, r = JSON.parse('{}');
for (const key of ['zz', 'count', 'same', Symbol('mine')])
    try { console.log(o[key]('x')); }
    catch (e) { console.log(e instanceof TypeError ? 'TypeError: ' + e.message : String(e)); }
try { console.log(r[Symbol('mine')]('abc')); }
catch (e) { console.log(e instanceof TypeError ? 'TypeError: ' + e.message : String(e)); }
`, {}, 'main.js').trimEnd(), 'TypeError: zz is not a function\nTypeError: count is not a function\nx\nTypeError: Symbol(mine) is not a function\nTypeError: Symbol(mine) is not a function'));
});
