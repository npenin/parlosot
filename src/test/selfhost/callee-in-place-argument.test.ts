/**
 * An arrow given to a function written where it is called takes the types of its parameters from it, as when the function is called by its name:
 * without them its parameters are `any`.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/callee-in-place-argument.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const types = `
'use native';
export class Box { size: number; constructor(size: number) { this.size = size; } }
`;

describe('an arrow given to a function written where it is called', () =>
{
    it('knows the types of its parameters', () => assert.deepStrictEqual(runProgram(`
import { Box } from './box.js';
interface Entry { box: Box; pattern?: RegExp }
type Test = (value: Entry) => boolean;
export function main(): i32
{
    const e: Entry = { box: new Box(3), pattern: /q/ };
    console.log(((f: Test): boolean => f(e))(x => x.box.size === 3 && x.pattern!.source === "q"));
    return 0 as i32;
}
`, { 'box.ts': types }).trimEnd(), 'true'));

    it('so does the callback of a find whose method the program may replace', () => assert.deepStrictEqual(runProgram(`
import { Box } from './box.js';
interface Entry { box: Box; pattern?: RegExp }
export function main(): i32
{
    const list: Entry[] = [{ box: new Box(1) }, { box: new Box(2), pattern: /b/ }];
    const wanted = "b";
    const found = (): string => { const e = list.find(x => x.box.size > 1 && (x.pattern ? x.pattern.source : '') === wanted); return e ? "found " + e.box.size : "none"; };
    console.log(found());
    (Array.prototype as any).find = function (): any { return undefined; };
    console.log(found());
    return 0 as i32;
}
`, { 'box.ts': types }).trimEnd().split('\n'), ['found 2', 'none']));
});
