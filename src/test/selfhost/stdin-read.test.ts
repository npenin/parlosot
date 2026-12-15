import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// `fs.readSync` on standard input (what the native compiler's `--batch -` reads its programs with)
describe('fs.readSync', () =>
{
    it('reads what a pipe sends, in chunks, and 0 at the end', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-stdin-read-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'main.tsn'), `import fs from 'node:fs';
export function main(): i32
{
    const chunk = new Uint8Array(4);
    let total = 0;
    let sum = 0;
    let chunks = 0;
    for (;;)
    {
        const got = fs.readSync(0, chunk);
        if (got === 0)
            break;
        chunks++;
        for (let i = 0; i < got; i++)
        {
            total++;
            sum += chunk[i]!;
        }
    }
    console.log(total, sum, chunks);
    return 0 as i32;
}
`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.tsn', '-c', path.join(repoRoot, 'compiler.config.json'), '--arch', process.arch === 'arm64' ? 'arm64' : 'x64', '-o', 'main.exe'], { cwd: dir, encoding: 'utf8' });
            assert.strictEqual(build.status, 0, build.stdout + build.stderr);
            const run = spawnSync(path.join(dir, 'main.exe'), [], { input: 'abcdefghij\n', encoding: 'utf8' });
            // 11 bytes, read 4 at a time: 3 chunks; 'a'..'j' is 97..106 (1015) plus the newline 10
            assert.strictEqual(run.stdout.trim(), '11 1025 3');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
