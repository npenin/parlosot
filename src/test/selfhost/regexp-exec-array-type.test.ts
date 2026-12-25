import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

// the name `RegExpExecArray` was typed as a plain `string[]`: `index` was no member of it
const body = `
function indexOf(found: RegExpExecArray): number
{
    return found.index;
}
export function main(): i32
{
    const re = new RegExp("b(c)?", "");
    const all: RegExpExecArray[] = [];
    all.push(re.exec("abc"));
    all.push(re.exec("éébd"));
    for (let i = 0; i < all.length; i++)
    {
        const found = all[i] as RegExpExecArray;
        console.log(found.index, indexOf(found), found.length, found[0], found[1] === undefined);
    }
    return 0 as i32;
}
`;
const expected = '1 1 2 bc false\n2 2 2 b true\n';

describe('RegExpExecArray written as a type', () =>
{
    it('has index and the groups', () => assert.equal(runProgram(body), expected));
});
