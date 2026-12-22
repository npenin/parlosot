// Runs each workload of this folder on Node and as a native executable of the compiler, checks that the output (the checksum) is the same
// everywhere, and prints the shortest of `--runs` times (`pnpm bench`). Programs are `.tsn` files with `export function main(): i32`; Node
// runs the same text with the types stripped and `main();` added, so the two sources are one file.
//   --runs <n>            timed runs per workload and engine (default 5; the shortest is kept)
//   --engines a,b         node, psot (native), psot-O (native, `-O`); default all three
//   --dir <folder>        the workloads (default: this folder)
// Names of workloads (`fib objects`) restrict the run. `<name>.expected` next to a workload holds its checksum; without it Node's output
// is the reference. The time is the whole process (start up included); `start` is the time of an empty program, shown apart.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const args = process.argv.slice(2);
const option = (name, fallback) =>
{
    const at = args.indexOf(name);
    return at >= 0 ? args.splice(at, 2)[1] : fallback;
};
const runs = Number(option('--runs', '5'));
const engines = option('--engines', 'node,psot,psot-O').split(',');
const directory = path.resolve(option('--dir', here));
const wanted = args;

const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-bench-'));

const empty = 'export function main(): i32\n{\n    return 0 as i32;\n}\n';

/** what an engine runs for a program: a command line, or a failure */
function prepare(engine, name, text)
{
    const base = path.join(work, `${engine}-${name}`);
    if (engine === 'node')
    {
        fs.writeFileSync(`${base}.mts`, `${text}\nmain();\n`);
        return { command: process.execPath, args: ['--no-warnings', `${base}.mts`] };
    }
    fs.writeFileSync(`${base}.tsn`, text);
    const build = spawnSync(process.execPath, [path.join(root, 'dist/cli.js'), `${base}.tsn`, '-c', path.join(root, 'compiler.config.json'), '--arch', arch, ...(engine === 'psot-O' ? ['-O'] : []), '-o', `${base}.exe`], { cwd: work, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (build.status !== 0)
        return { failure: `compile failed (${build.signal ?? build.status})` };
    return { command: `${base}.exe`, args: [] };
}

/** the output and the shortest time in ms of `count` runs */
function measure(program, count)
{
    let best = Infinity;
    let output;
    for (let run = 0; run < count; run++)
    {
        const start = process.hrtime.bigint();
        const result = spawnSync(program.command, program.args, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 });
        best = Math.min(best, Number(process.hrtime.bigint() - start) / 1e6);
        if (result.status !== 0)
            return { failure: `run failed (${result.signal ?? result.status})` };
        output = result.stdout;
    }
    return { output: output.trim(), ms: best };
}

/** the engines whose output is not the expected checksum: [engine, what it printed] */
export function mismatches(expected, outputs)
{
    return Object.entries(outputs).filter(([, output]) => output !== expected);
}

function main()
{
    const names = fs.readdirSync(directory).filter(file => file.endsWith('.tsn')).map(file => path.basename(file, '.tsn')).filter(name => !wanted.length || wanted.includes(name)).sort();
    if (!names.length)
    {
        console.error(`no workload in ${directory}`);
        return 1;
    }
    let failed = false;
    const rows = [];
    const start = {};
    for (const engine of engines)
    {
        const program = prepare(engine, 'empty', empty);
        start[engine] = program.failure ? NaN : measure(program, runs).ms;
    }
    for (const name of names)
    {
        const text = fs.readFileSync(path.join(directory, `${name}.tsn`), 'utf8');
        const expectedFile = path.join(directory, `${name}.expected`);
        let expected = fs.existsSync(expectedFile) ? fs.readFileSync(expectedFile, 'utf8').trim() : undefined;
        const row = { name, ms: {}, notes: [] };
        const outputs = {};
        for (const engine of engines)
        {
            const program = prepare(engine, name, text);
            const result = program.failure ? program : measure(program, runs);
            if (result.failure)
            {
                row.notes.push(`${engine}: ${result.failure}`);
                failed = true;
                continue;
            }
            row.ms[engine] = result.ms;
            outputs[engine] = result.output;
            // without an expected file, the first engine that ran (Node by default) is the reference
            expected ??= result.output;
        }
        for (const [engine, output] of mismatches(expected, outputs))
        {
            row.notes.push(`${engine}: checksum mismatch (expected ${JSON.stringify(expected)}, got ${JSON.stringify(output)})`);
            failed = true;
        }
        rows.push(row);
    }
    const width = Math.max(...names.map(name => name.length), 5);
    const cell = (value, size) => String(value).padStart(size);
    const time = value => value === undefined ? '-' : value.toFixed(1);
    console.log(`shortest of ${runs} runs, ms (whole process); start-up: ${engines.map(engine => `${engine} ${time(start[engine])}`).join(', ')}`);
    console.log(`${'workload'.padEnd(width)} ${engines.map(engine => cell(engine, 9)).join(' ')}${engines.includes('node') ? '   psot / node' + (engines.includes('psot-O') ? '   psot-O / node' : '') : ''}`);
    for (const row of rows)
    {
        const ratio = engine => row.ms[engine] !== undefined && row.ms.node !== undefined ? `${((row.ms[engine] - start[engine]) / Math.max(row.ms.node - start.node, 0.1)).toFixed(2)}x` : '-';
        const ratios = engines.includes('node') ? `   ${cell(engines.includes('psot') ? ratio('psot') : '-', 10)}${engines.includes('psot-O') ? `   ${cell(ratio('psot-O'), 14)}` : ''}` : '';
        console.log(`${row.name.padEnd(width)} ${engines.map(engine => cell(time(row.ms[engine]), 9)).join(' ')}${ratios}`);
        for (const note of row.notes)
            console.log(`  ! ${note}`);
    }
    console.log('ratios: (time - start-up) of the engine / (time - start-up) of Node');
    return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    try
    {
        process.exitCode = main();
    }
    finally
    {
        fs.rmSync(work, { recursive: true, force: true });
    }
