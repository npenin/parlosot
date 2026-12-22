// Times the Node compiler and the native `psot` on the same command lines and compares the IR they write (`pnpm bench:native`).
// Uses `build/psot` and, when it exists, `build/psot-O` (`pnpm build:native`, `pnpm build:native -O`).
// `--runs <n>` timed runs per case (default 5; the median is shown). Programs may be given as arguments.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const at = args.indexOf('--runs');
const runs = at >= 0 ? Number(args.splice(at, 2)[1]) : 5;
const programs = args.length ? args : ['examples/hello-world.tsn', 'examples/math.tsn', 'examples/hello-libc.tsn', 'examples/ownership.tsn'];

const compilers = [{ name: 'node', command: process.execPath, prefix: [path.join(root, 'dist/cli.js')] }];
for (const name of ['psot', 'psot-O'])
{
    const binary = path.join(root, 'build', name);
    if (fs.existsSync(binary))
        compilers.push({ name, command: binary, prefix: [] });
}
if (compilers.length === 1)
{
    console.error('No native compiler: run `pnpm build:native` first.');
    process.exit(1);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-bench-'));

/** one compile into `directory`: its time, whether it worked, and what it wrote there */
function compile(compiler, program, flags, output, directory)
{
    fs.rmSync(directory, { recursive: true, force: true });
    fs.mkdirSync(directory, { recursive: true });
    const start = process.hrtime.bigint();
    const result = spawnSync(compiler.command, [...compiler.prefix, program, ...flags, '-o', path.join(directory, output)], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    return { seconds, ok: result.status === 0, status: result.signal ?? result.status };
}

const files = directory => new Map(fs.readdirSync(directory).filter(name => name.endsWith('.ll')).map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')]));
const median = times => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];

const cases = [];
for (const program of programs)
    cases.push({ program, what: 'IR', flags: ['--no-cache'], output: 'out.ll' });
const hello = programs[0];
cases.push({ program: hello, what: 'executable, no caches', flags: ['--arch', process.arch === 'arm64' ? 'arm64' : 'x64', '--no-cache'], output: 'a.out' });
cases.push({ program: hello, what: 'executable, cached runtime', flags: ['--arch', process.arch === 'arm64' ? 'arm64' : 'x64'], output: 'a.out' });

console.log(`median of ${runs} runs, seconds`);
for (const { program, what, flags, output } of cases)
{
    const row = [];
    let reference;
    for (const compiler of compilers)
    {
        const directory = path.join(work, compiler.name, path.basename(program));
        const results = [];
        // one run that is not timed fills the file and code caches
        for (let run = 0; run <= runs; run++)
        {
            results.push(compile(compiler, program, flags, output, directory));
            if (!results.at(-1).ok)
                break;
        }
        const last = results.at(-1);
        let note = '';
        if (!last.ok)
            note = ` (failed: ${last.status})`;
        else if (what === 'IR')
        {
            const written = files(directory);
            if (!reference)
                reference = written;
            else
            {
                const differing = [...new Set([...reference.keys(), ...written.keys()])].filter(file => reference.get(file) !== written.get(file));
                note = differing.length ? ` (IR: ${differing.length} of ${reference.size} files differ)` : ' (same IR)';
            }
        }
        row.push(`${compiler.name} ${last.ok ? median(results.slice(1).map(result => result.seconds)).toFixed(2) : '-'}${note}`);
    }
    console.log(`${program} [${what}]: ${row.join(', ')}`);
}
fs.rmSync(work, { recursive: true, force: true });
