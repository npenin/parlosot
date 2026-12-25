import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
function run()
{
    // the text a function returns is put in as it is
    console.log('abc'.replace(/(b)/, () => '$1$&$$'), 'abc'.replace('b', () => '$&'), 'abcb'.replaceAll('b', () => '$&'));
    console.log('abc'.replace(/b/, () => 42), 'abc'.replace(/b/, () => undefined), 'abc'.replace(/b/, () => true), 'abc'.replace('b', () => ''));
    console.log('abc'.replace('b', () => [1, 2]));
    try
    {
        console.log('abc'.replace(/b/, () => { throw new Error('boom'); }));
    }
    catch (error)
    {
        console.log(error.message);
    }
    try
    {
        console.log('abc'.replaceAll(/b/, () => 'x'));
    }
    catch (error)
    {
        console.log(error instanceof TypeError);
    }
    // text still expands its patterns
    console.log('abc'.replace(/(b)/, '[$1$&]'));
}
`;

describe('what a function given to replace or replaceAll returns', () =>
{
    it('becomes text, unexpanded, and what it throws goes to the caller', () => assert.equal(runProgram(`${source}\nrun();\n`, {}, 'main.js'), nodeOutput(`${source}\nconst main = run;`)));
});
