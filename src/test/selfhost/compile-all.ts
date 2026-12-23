import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** what the compiler says about each program; one process compiles them all, and the runtime once */
export function compileAll(sources: string[]): string[]
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-refused-'));
    try
    {
        const at = (index: number, extension: string) => path.join(dir, `program${index}.${extension}`);
        const jobs = sources.map((source, index) =>
        {
            fs.writeFileSync(at(index, 'tsn'), source);
            return JSON.stringify([at(index, 'tsn'), '-o', at(index, 'll'), '--log', at(index, 'log')]);
        });
        fs.writeFileSync(path.join(dir, 'jobs.jsonl'), jobs.join('\n') + '\n');
        spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), '-c', path.join(repoRoot, 'compiler.config.json'), '--batch', path.join(dir, 'jobs.jsonl')], { cwd: dir, encoding: 'utf8' });
        return sources.map((_, index) => fs.readFileSync(at(index, 'log'), 'utf8'));
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
