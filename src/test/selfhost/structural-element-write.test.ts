import assert from 'node:assert';
import { describe, it } from 'node:test';
import { runProgram } from './run-program.js';

const run = (body: string): string[] => runProgram(`
type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
export function main(): i32
{
${body}
    return 0 as i32;
}`).trim().split('\n');

describe('a write on an array held as an object type', () =>
{
    it('changes the element it reads', () => assert.deepStrictEqual(run(`
    const items: unknown = [{ kind: 'a' }, { kind: 'b' }];
    const fields = items as Fields;
    for (const key of Object.keys(fields))
        fields[key] = { ...(fields[key] as object), seen: key };
    console.log(JSON.stringify(items));`), ['[{"kind":"a","seen":"0"},{"kind":"b","seen":"1"}]']));

    it('changes elements met in a walk over a tree', () => assert.deepStrictEqual(run(`
    const visit = (value: unknown): void =>
    {
        if (!isObject(value))
            return;
        for (const key of Object.keys(value))
        {
            const child = value[key];
            if (isObject(child) && child.kind === 'leaf')
                value[key] = { ...(child as object), marked: true };
            else
                visit(child);
        }
    };
    const root = { members: [{ kind: 'node' }, { kind: 'leaf' }], own: { kind: 'leaf' } };
    visit(root);
    console.log(JSON.stringify(root));`), ['{"members":[{"kind":"node"},{"kind":"leaf","marked":true}],"own":{"kind":"leaf","marked":true}}']));

    it('keeps numbers as numbers, appends, and sets the length', () => assert.deepStrictEqual(run(`
    const numbers: number[] = [1, 2, 3];
    const held: unknown = numbers;
    const fields = held as Fields;
    fields['1'] = 20;
    fields['3'] = 4;
    console.log(numbers[1] + 1, numbers.length, numbers.join());
    fields['length'] = 2;
    fields['extra'] = 'x';
    console.log(numbers.length, numbers.join(), fields['extra']);`), ['21 4 1,20,3,4', '2 1,20 x']));

    it('changes a typed array', () => assert.deepStrictEqual(run(`
    const bytes: unknown = new Uint8Array([1, 2]);
    const fields = bytes as Fields;
    fields['1'] = 260;
    console.log(fields['0'], fields['1']);`), ['1 4']));

    it('is a TypeError on a string', () => assert.deepStrictEqual(run(`
    const text: unknown = 'ab';
    const fields = text as Fields;
    try { fields['x'] = 1; console.log('written'); }
    catch (e) { console.log(e instanceof TypeError); }`), ['true']));
});
