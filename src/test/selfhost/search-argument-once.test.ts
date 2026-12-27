/**
 * The argument of `xs.indexOf(f())`, `includes`, `lastIndexOf` and `join` is evaluated once, whatever the length of the array, and not at all when there is no array.
 * (They are compiled as functions that run for each element: the argument was evaluated in there.)
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/search-argument-once.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const run = (body: string): string[] =>
    runProgram(`
let log = "";
function note(name: string): number { log = log + name; return 5; }
function dash(): string { log = log + "s"; return "-"; }
function show(label: string, value: any): void { console.log(label, value, log); log = ""; }
export function main(): i32
{
    const xs = [1, 2, 3, 4]; const none: number[] = [];
    const maybe = (there: boolean): number[] | undefined => there ? [1, 2, 3] : undefined;
    ${body}
    return 0 as i32;
}
`).trimEnd().split('\n');

describe('the argument of a search in an array', () =>
{
    it('is evaluated once', () => assert.deepStrictEqual(run(`
    show("indexOf", xs.indexOf(note("a"))); show("includes", xs.includes(note("a"))); show("lastIndexOf", xs.lastIndexOf(note("a"))); show("join", xs.join(dash()));`),
        ['indexOf -1 a', 'includes false a', 'lastIndexOf -1 a', 'join 1-2-3-4 s']));

    it('is evaluated for an empty array too', () => assert.deepStrictEqual(run(`
    show("indexOf", none.indexOf(note("a"))); show("join", [1].join(dash()));`), ['indexOf -1 a', 'join 1 s']));

    it('changes a variable once', () => assert.deepStrictEqual(run(`
    let k = 0; show("indexOf", xs.indexOf(++k)); show("includes", xs.includes(k++)); console.log(k);`), ['indexOf 0 ', 'includes true ', '2']));

    it('is evaluated once behind ?., and not without an array', () => assert.deepStrictEqual(run(`
    show("indexOf", maybe(true)?.indexOf(note("a")) === -1); show("includes", maybe(true)?.includes(note("a")) === false);
    show("lastIndexOf", maybe(true)?.lastIndexOf(note("a")) === -1); show("join", maybe(true)?.join(dash()) === "1-2-3");
    show("no indexOf", maybe(false)?.indexOf(note("a")) === -1); show("no includes", maybe(false)?.includes(note("a")) === true); show("no join", maybe(false)?.join(dash()) === "");`),
        ['indexOf true a', 'includes true a', 'lastIndexOf true a', 'join true s', 'no indexOf false ', 'no includes false ', 'no join false']));
});
