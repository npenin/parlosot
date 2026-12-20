import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Compiles a `.tsn` program to a native executable, runs it and returns its stdout.
 * Runs inside a private temp directory (inside the repo, so relative imports resolve) because the CLI
 * writes `a.out`, `out.ll`, ... into its working directory and test files run in parallel.
 */
export function runProgram(source: string, files: Record<string, string> = {}, entry = 'main.tsn'): string
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-run-'));
    try
    {
        const file = path.join(dir, entry);
        fs.writeFileSync(file, source);
        for (const [name, content] of Object.entries(files))
        {
            fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
            fs.writeFileSync(path.join(dir, name), content);
        }
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '-r', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        if (build.status !== 0)
            throw new Error(`compile/run failed (${build.status})\n${build.stdout}\n${build.stderr}`);
        const marker = build.stdout.indexOf('Running:');
        const afterMarker = marker < 0 ? '' : build.stdout.slice(marker + 'Running:'.length);
        return afterMarker.replace(/\nExit code: \d+\s*$/, '').replace(/^\n/, '');
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
