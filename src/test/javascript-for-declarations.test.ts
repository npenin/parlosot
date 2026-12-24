import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';
import assert from 'node:assert/strict';

const source = `
export function run(): string
{
    let out = '';
    for (let i = 0, j = 10; i < j; i += 3, j--)
        out += i + ':' + j + ' ';
    for (let start = 0, end = 0, unset: number | undefined; start < 2; start = end)
    {
        end = start + 1;
        out += start + ' ' + unset + ' ';
    }
    for (let one = 0; one < 2; one++)
        out += one;
    return out;
}
`;

it('JavaScript backend: a loop head with several declarations is one declaration', () =>
{
    const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
    const directory = mkdtempSync(join(repositoryRoot, '.javascript-for-'));
    try
    {
        const input = join(directory, 'main.ts'), output = join(directory, 'main.js');
        writeFileSync(input, source);
        const build = spawnSync(process.execPath, [join(repositoryRoot, 'dist/cli.js'), input, '-t', 'compiler/javascript', '-p', 'full', '-o', output], { cwd: repositoryRoot, encoding: 'utf8' });
        assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
        const run = spawnSync(process.execPath, ['--input-type=module', '-e', `console.log((await import(${JSON.stringify(output)})).run())`], { cwd: repositoryRoot, encoding: 'utf8' });
        assert.equal(run.stdout.trim(), '0:10 3:9 6:8 0 undefined 1 undefined 01', run.stderr);
    }
    finally
    {
        rmSync(directory, { recursive: true, force: true });
    }
});
