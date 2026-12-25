import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

// the objects of a pattern share one matcher and its slots: a match is read whole before the function runs
const source = `
function run()
{
    const pattern = /(\\w)(\\d)/g;
    console.log('a1 b2 c3'.replace(pattern, (match, letter, digit, offset) =>
    {
        pattern.exec('z9');
        const other = new RegExp('(\\\\w)(\\\\d)', 'g').exec('y8');
        const inner = (match + 'x9').replace(pattern, (again, first, second) => second + first);
        return letter + digit + offset + inner + other[1] + 'w7'.replace(/(\\w)(\\d)/g, '$2$1');
    }));
    console.log(pattern.lastIndex);
    const single = /(b)(c)?/;
    console.log('abcab'.replace(single, (match, b, c) => single.test('b') + b + c));
}
`;

describe('a function given to replace', () =>
{
    it('may use the same pattern', () => assert.equal(runProgram(`${source}\nrun();\n`, {}, 'main.js'), nodeOutput(`${source}\nconst main = run;`)));
});
