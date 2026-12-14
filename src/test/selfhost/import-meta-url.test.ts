import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('import.meta.url and URL, natively', () =>
{
    it('is the URL the module had when it was compiled', () =>
    {
        const out = runProgram(`import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
export function main(): i32
{
    const here = fileURLToPath(import.meta.url);
    console.log(import.meta.url.startsWith('file:///'), path.extname(here), fs.existsSync(here));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'true .tsn true');
    });

    it('resolves references as Node does', () =>
    {
        const base = 'file:///a/b/c/d.js';
        const references = ['e.tsn', './e.tsn', '../e.tsn', '../../../../x/y', '/root', '..', '.', '?q=1', '#f', '', 'with space/%25', '//host/p', 'https://x.org/a/./b'];
        const out = runProgram(`import { fileURLToPath, pathToFileURL } from 'node:url';
export function main(): i32
{
    for (const reference of ${JSON.stringify(references)})
        console.log(new URL(reference, '${base}').href);
    console.log(new URL('../g', new URL('${base}')).pathname);
    console.log(fileURLToPath(new URL('with space/100%25', '${base}')));
    console.log(pathToFileURL('/tmp/a b#c?d%e').href);
    return 0 as i32;
}
`);
        const expected = [...references.map(reference => new URL(reference, base).href), new URL('../g', base).pathname, '/a/b/c/with space/100%', 'file:///tmp/a%20b%23c%3Fd%25e'];
        assert.equal(out.trim(), expected.join('\n'));
    });

    it('leaves the name to a program that declares its own URL class', () =>
    {
        const out = runProgram(`class URL
{
    path: string = 'mine';
}
export function main(): i32
{
    console.log(new URL().path);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'mine');
    });
});
