/**
 * Builds and runs every example the repository ships (`examples/`, `extensions/`) and checks what it prints.
 * A new file there needs an entry here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

interface Expected
{
    /** exactly what the program prints */
    readonly stdout: string;
    /** its exit code, 0 when left out */
    readonly status?: number;
    /** more arguments for the compiler */
    readonly args?: readonly string[];
}

const programs: Record<string, Expected> = {
    'examples/hello-libc.tsn': { stdout: 'Hello from TypeScript compiled to LLVM!\nWrote: 100 bytes\n' },
    'examples/hello-world.tsn': { stdout: 'Hello world\n\n' },
    // the result is the exit code: multiply(matrix add(math add(5, 3)), 2)
    'examples/main.tsn': { stdout: '', status: 32 },
    'examples/ownership.tsn': { stdout: 'buffer dropped\nbuffer dropped\nend of demo\nbuffer dropped\nok\n' },
    'examples/simple-hello.ts': { stdout: '' },
    'extensions/int-divide.tsn': { stdout: '3\n7\n-3\n', args: ['-e', './extensions/int-divide.js'] },
};

/** files that are not programs of their own: what they belong to is in `programs` */
const parts = ['examples/math.tsn', 'examples/matrix.tsn', 'extensions/int-divide.js'];

describe('the shipped examples', () =>
{
    it('are all listed in this test', () =>
    {
        // (git's list: a working copy may hold programs that are not shipped)
        const shipped = execFileSync('git', ['ls-files', 'examples', 'extensions'], { cwd: repositoryRoot, encoding: 'utf8' })
            .split('\n').filter(name => /\.(tsn|ts|js)$/.test(name));
        assert.deepEqual(shipped.sort(), [...Object.keys(programs), ...parts].sort());
    });

    for (const [program, expected] of Object.entries(programs))
    {
        it(`${program} compiles and runs`, () =>
        {
            const directory = mkdtempSync(join(repositoryRoot, 'tmp-examples-'));
            try
            {
                const executable = join(directory, 'program');
                const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
                const build = spawnSync(process.execPath, [join(repositoryRoot, 'dist/cli.js'), program, '--arch', arch, '-o', executable, ...expected.args ?? []], { cwd: repositoryRoot, encoding: 'utf8' });
                assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`.slice(-3000));

                const run = spawnSync(executable, [], { encoding: 'utf8' });
                assert.deepEqual({ status: run.status, signal: run.signal, stdout: run.stdout }, { status: expected.status ?? 0, signal: null, stdout: expected.stdout });
            }
            finally
            {
                rmSync(directory, { recursive: true, force: true });
            }
        });
    }
});
