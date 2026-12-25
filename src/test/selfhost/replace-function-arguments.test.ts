import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
function run()
{
    const show = (match, ...rest) => { console.log(rest.length, match, rest.join('|')); return '[' + match + ']'; };
    console.log('abcabc'.replace('b', show));
    console.log('abcabc'.replaceAll('b', show));
    console.log('abcabc'.replace(/b/, show));
    console.log('abcabc'.replace(/b/g, show));
    console.log('abcabc'.replaceAll(/b/g, show));
    console.log('none'.replace(/b/g, show), 'none'.replace('b', show));
    // a group that took no part
    console.log('ab b'.replace(/(a)?b/g, (match, group) => group === undefined ? 'absent' : group));
    // offsets count as indexOf does
    const text = 'h\\u00e9\\u20acb b';
    console.log(text.indexOf('b'), text.replace(/b/g, (match, offset, whole) => offset + (whole === text ? '=' : '!')));
    console.log(text.replaceAll('b', (match, offset, whole) => offset + (whole === text ? '=' : '!')));
    console.log('\\u{1f600}b'.replace(/b/, (match, offset, whole) => offset === whole.indexOf('b')), '\\u{1f600}b'.replace('b', (match, offset, whole) => offset === whole.indexOf('b')));
    // empty matches
    console.log('abc'.replace(/x*/g, (match, offset) => '-' + offset), 'abc'.replaceAll('', () => '-'), 'abc'.replace('', () => '-'));
    // fewer parameters than arguments, and more arguments than a call through a value takes
    console.log('2026-12-25'.replace(/(\\d+)-(\\d+)-(\\d+)/, (match, year, month) => month + '/' + year));
    console.log('abcdefghij'.replace(/(.)(.)(.)(.)(.)(.)(.)(.)/, (match, a, b) => b + a));
}
`;

describe('what a function given to replace or replaceAll receives', () =>
{
    it('is what it receives in Node', () => assert.equal(runProgram(`${source}\nrun();\n`, {}, 'main.js'), nodeOutput(`${source}\nconst main = run;`)));
});
