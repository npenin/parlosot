import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// the conformance cases are checked where they run (conformance.test.ts); the examples are compiled here
describe('no JSValue meets a ptr without a conversion', () =>
{
    for (const example of fs.readdirSync(path.join(repoRoot, 'examples')).filter(name => name.endsWith('.tsn')))
    {
        it(`in examples/${example}`, () =>
        {
            const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-values-'));
            try
            {
                const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), path.join(repoRoot, 'examples', example),
                    '--check-values', '-o', path.join(dir, 'out.ll'), '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: repoRoot, encoding: 'utf8' });
                assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`.slice(-3000));
                assert.deepEqual(build.stdout.split('\n').filter(line => line.startsWith('JSValue mix')), []);
            }
            finally
            {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });
    }
});
