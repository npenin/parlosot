import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('-r', () =>
{
    for (const [name, outputArgument] of [
        ['an absolute -o path', (directory: string) => join(directory, 'program')],
        ['a relative -o path', (directory: string) => join(relative(repositoryRoot, directory), 'program')],
        ['a bare -o file name', (directory: string) => `${basename(directory)}.out`],
    ] as const)
    {
        it(`runs the executable built at ${name}`, () =>
        {
            const directory = mkdtempSync(join(repositoryRoot, 'tmp-cli-run-'));
            const source = join(directory, 'main.tsn');
            const output = outputArgument(directory);
            writeFileSync(source, "import { puts } from 'std:libc';\n\nexport function main(): i32\n{\n    puts('it ran');\n    return 0 as i32;\n}\n");
            try
            {
                const result = spawnSync(process.execPath, [join(repositoryRoot, 'dist/cli.js'), source, '-r', '-o', output], { cwd: repositoryRoot, encoding: 'utf8' });
                assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
                assert.match(result.stdout, /it ran/);
            }
            finally
            {
                rmSync(directory, { recursive: true, force: true });
                // (the bare file name is written to the working directory)
                if (output === `${basename(directory)}.out`)
                    rmSync(join(repositoryRoot, output), { force: true });
            }
        });
    }
});
