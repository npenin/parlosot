// Builds the compiler with itself and compares the IR the two write (`pnpm selfhost:check`, a few minutes, needs llc and clang).
// Programs may be given as arguments. Exit code 1 when a program that used to match no longer does.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

/** must give the same IR */
const identical = ['examples/hello-world.tsn', 'examples/math.tsn', 'examples/test-hello.tsn'];
/** known not to (ROADMAP.md, self-hosting): reported, and worth moving above once they do */
const knownDifferent = ['examples/hello-libc.tsn', 'examples/ownership.tsn'];

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tsn-selfhost-'));
const native = path.join(work, 'driver');
const run = (command, args) => spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });

console.log('building the compiler with itself...');
const build = run(process.execPath, ['dist/cli.js', path.join(here, 'driver.tsn'), '-c', 'compiler.config.json', '--arch', process.arch, '-o', native]);
if (build.status !== 0)
{
    fs.writeFileSync(path.join(work, 'build.log'), build.stdout + build.stderr);
    console.error(`the self-compile failed: see ${path.join(work, 'build.log')}`);
    process.exit(1);
}

/** compiles `program` with `command`, into `directory`; what differs from a successful run */
function emit(command, args, program, directory)
{
    fs.mkdirSync(directory, { recursive: true });
    const result = run(command, [...args, program, directory]);
    const files = new Map(fs.readdirSync(directory).map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')]));
    return { ok: result.status === 0 && files.size > 0, status: result.signal ?? result.status, files };
}

const asked = process.argv.slice(2);
let failed = false;
for (const program of asked.length ? asked : [...identical, ...knownDifferent])
{
    const name = path.basename(program);
    const reference = emit(process.execPath, [path.join(here, 'node-driver.mjs')], program, path.join(work, 'node', name));
    const built = emit(native, [], program, path.join(work, 'native', name));
    const differing = [...new Set([...reference.files.keys(), ...built.files.keys()])].filter(file => reference.files.get(file) !== built.files.get(file));
    const same = reference.ok && built.ok && differing.length === 0;
    const expected = !knownDifferent.includes(program);
    console.log(`${same ? 'same     ' : expected ? 'DIFFERENT' : 'different'} ${program}`
        + (same ? '' : ` (node ${reference.status}, native ${built.status}, ${differing.length} of ${reference.files.size} files differ)`)
        + (same && !expected ? ' (listed as different: update run.mjs)' : ''));
    failed ||= !same && expected;
}
if (failed)
    console.log(`outputs are in ${work}`);
else
    fs.rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
