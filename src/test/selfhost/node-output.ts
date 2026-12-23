import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** what Node prints for `source`, a program of the dialect that is TypeScript too (types are stripped) and exports `main` */
export function nodeOutput(source: string): string
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-node-output-'));
    try
    {
        const file = path.join(dir, 'main.mts');
        fs.writeFileSync(file, `${source}\nmain();\n`);
        const run = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', file], { cwd: dir, encoding: 'utf8' });
        if (run.status !== 0)
            throw new Error(`node failed (${run.status})\n${run.stdout}\n${run.stderr}`);
        return run.stdout;
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
