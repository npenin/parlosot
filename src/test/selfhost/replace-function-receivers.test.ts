import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
function twice(match: string): string
{
    return match + match;
}
class Own
{
    replace(pattern: any, replacement: any): string { return 'own'; }
}
function maybe(present: boolean): string | undefined
{
    return present ? 'abc' : undefined;
}
export function main()
{
    const typed: string = 'abcabc';
    const held: any = typed;
    const mark: any = (match: any) => '<' + match + '>';
    const pattern: any = /b/g;
    const word: any = 'b';
    console.log(typed.replace('b', twice), typed.replace(/b/g, twice), typed.replaceAll('b', twice), typed.replaceAll(/b/g, twice));
    console.log(typed.replace('b', mark), typed.replace(/b/g, mark), typed.replaceAll('b', mark), typed.replaceAll(/b/g, mark));
    console.log(held.replace('b', twice), held.replace(/b/g, twice), held.replaceAll('b', twice), held.replaceAll(/b/g, twice));
    console.log(held.replace('b', mark), held.replace(/b/g, mark), held.replaceAll('b', mark), held.replaceAll(/b/g, mark));
    console.log(held.replace('b', (match: string) => match.toUpperCase()), held.replace(/b/g, (match: string) => match.toUpperCase()));
    console.log(typed.replace(pattern, mark), typed.replace(word, mark), held.replace(pattern, mark), held.replaceAll(word, mark));
    // only the value of a replacement held as any says whether it is a function
    const text: any = '[x]';
    console.log(typed.replace('b', text), typed.replace(/b/g, text), held.replace('b', text), held.replace(/b/g, text), held.replaceAll('b', text));
    const own: any = new Own();
    console.log(own.replace('b', twice));
    console.log(maybe(true)?.replace(/b/, twice), maybe(false)?.replace(/b/, twice), maybe(false)?.replace('b', twice));
    const absent: any = undefined;
    console.log(absent?.replace(/b/, twice));
}
`;

describe('replace and replaceAll with a function', () =>
{
    it('take a receiver, a pattern and a function typed or held as any', () =>
        assert.equal(runProgram(source.replace('main()', 'main(): i32').replace(/\}\s*$/, '    return 0 as i32;\n}\n')), nodeOutput(source)));
});
