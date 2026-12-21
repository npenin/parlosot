/**
 * Feature parity with rustc, measured on its own test suite (`vendor/rust/tests/ui`, tag 1.97.1). RUST_PLAN.md, stage P0.
 *
 *     node tools/rust/ui.mjs [--jobs N] [--limit N] [--filter text] [--keep]
 *
 * For each test (each revision of it), the installed rustc is the reference: what it accepts, this compiler must accept,
 * and the executable of a program must be the same file; what it rejects, this compiler must reject. rustc's answers are
 * kept in `build/rust-ui/rustc/` (by content, version and flags), so a second run only runs this compiler.
 * Results: `build/rust-ui/results.jsonl` and a summary on stdout.
 *
 * Not run yet (counted as skipped): tests that need auxiliary crates, another target, or a feature of compiletest this
 * runner lacks. Needs a build (`pnpm build`), on an Apple silicon Mac with the Rust the plan pins.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const suite = path.join(root, 'vendor/rust/tests/ui');
const output = path.join(root, 'build/rust-ui');
const argument = (name, fallback) => { const index = process.argv.indexOf(`--${name}`); return index < 0 ? fallback : process.argv[index + 1]; };

/** the directives of a test: `//@ name: value` lines */
function directivesOf(source)
{
    const directives = [];
    for (const line of source.split('\n'))
    {
        const match = /^\s*\/\/@\s*(\[[\w,-]+\]\s*)?([\w-]+)\s*:?\s*(.*)$/.exec(line);
        if (match)
            directives.push({ revisions: match[1]?.slice(1, -1).replace(']', '').split(',').map(x => x.trim()), name: match[2], value: match[3].trim() });
    }
    return directives;
}

/** what this machine is, as the `only-` and `ignore-` directives name it */
const thisTarget = new Set(['aarch64', 'arm64', 'macos', 'apple', 'darwin', 'unix', '64bit', 'aarch64-apple-darwin', 'llvm', 'stable', 'little-endian']);
/** what it cannot do: another target's LLVM, sanitizers, the profiler, ... */
const missing = /^needs-(llvm-components|sanitizer|profiler|rust-lld|xray|wasmtime|crate-type|target-has-atomic-(?!8|16|32|64|ptr)|force-clang|git-hash|run-enabled|llvm-zstd|enzyme|offload|gpu)/;

function forThisTarget(name)
{
    if (name.startsWith('only-'))
        return thisTarget.has(name.slice(5));
    if (name.startsWith('ignore-'))
        return !thisTarget.has(name.slice(7)) && name !== 'ignore-test';
    return !missing.test(name);
}

/** the ways to compile a test, or why it is skipped */
function casesOf(file)
{
    const source = readFileSync(file, 'utf8');
    const directives = directivesOf(source);
    const revisions = directives.find(d => d.name === 'revisions')?.value.split(/[\s,]+/).filter(Boolean) ?? [undefined];
    return revisions.map(revision =>
    {
        const own = directives.filter(d => !d.revisions || revision && d.revisions.includes(revision));
        const has = name => own.find(d => d.name === name);
        const skip = ['aux-build', 'aux-crate', 'aux-bin', 'proc-macro', 'aux-codegen-backend'].find(has) ? 'auxiliary crates'
            : own.find(d => !forThisTarget(d.name)) ? 'not for this target'
                : has('known-bug') ? 'a known bug' : has('run-rustfix') && !has('run-pass') ? undefined : undefined;
        const flags = [];
        for (const d of own.filter(d => d.name === 'compile-flags'))
            flags.push(...d.value.split(/\s+/).filter(Boolean));
        const edition = has('edition')?.value;
        if (edition)
            flags.push(`--edition=${edition}`);
        if (revision)
            flags.push('--cfg', revision);
        const run = ['run-pass', 'run-fail', 'run-crash'].find(has);
        const build = ['build-pass', 'build-fail'].find(has);
        // what kind of output rustc is asked for: a program to run, an object, or only the analysis
        const mode = run ? 'run' : build ? 'build' : 'check';
        const unsupportedFlag = flags.find(flag => /^-Z|--test$|--crate-type=?(dylib|cdylib|proc-macro|staticlib)|--target|-Cpanic=abort|-C\s*panic=abort|-Clto|-Cincremental/.test(flag));
        return { file, revision, flags, mode, skip: skip ?? (unsupportedFlag ? `flag ${unsupportedFlag}` : undefined) };
    });
}

function listTests(directory, filter)
{
    const found = [];
    for (const entry of readdirSync(directory, { withFileTypes: true }))
    {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory())
        {
            // (the files of `auxiliary/` folders are crates other tests use)
            if (entry.name !== 'auxiliary')
                found.push(...listTests(full, filter));
        }
        else if (entry.name.endsWith('.rs') && (!filter || full.includes(filter)))
            found.push(full);
    }
    return found;
}

const rustcVersion = spawnSync('rustc', ['-vV'], { encoding: 'utf8' }).stdout;

/** rustc's answer for a case, from the cache when it has it: `{ accepted, executable? }` */
function reference(testCase, directory)
{
    const key = createHash('sha256').update(rustcVersion).update(readFileSync(testCase.file)).update(JSON.stringify([testCase.flags, testCase.mode, path.basename(testCase.file)])).digest('hex');
    const cached = path.join(output, 'rustc', `${key}.json`);
    if (existsSync(cached))
    {
        const answer = JSON.parse(readFileSync(cached, 'utf8'));
        if (!answer.executable || existsSync(answer.executable))
            return answer;
    }
    const name = path.basename(testCase.file, '.rs');
    const emit = testCase.mode === 'check' ? ['--emit=metadata'] : [];
    const result = spawnSync('rustc', ['-Awarnings', ...testCase.flags, ...emit, `${name}.rs`, '-o', name], { cwd: directory, encoding: 'utf8', timeout: 120000 });
    const accepted = result.status === 0;
    let executable;
    if (accepted && testCase.mode !== 'check' && existsSync(path.join(directory, name)))
    {
        executable = path.join(output, 'rustc', `${key}.bin`);
        cpSync(path.join(directory, name), executable);
    }
    const answer = { accepted, ...(executable ? { executable } : {}), error: accepted ? undefined : /^error(\[\w+\])?:.*$/m.exec(result.stderr ?? '')?.[0] };
    mkdirSync(path.dirname(cached), { recursive: true });
    writeFileSync(cached, JSON.stringify(answer));
    return answer;
}

/** one shard: runs its cases, prints one JSON line per case */
async function shard(cases)
{
    const { buildRust, compileRust, findToolchain } = await import(path.join(root, 'dist/extensions/rust/index.js'));
    const print = text => process.stdout.write(`${text}\n`);
    console.log = () => undefined;
    const toolchain = findToolchain();
    for (const testCase of cases)
    {
        const relative = path.relative(suite, testCase.file) + (testCase.revision ? `#${testCase.revision}` : '');
        if (testCase.skip)
        {
            print(JSON.stringify({ test: relative, result: 'skipped', reason: testCase.skip }));
            continue;
        }
        const directory = mkdtempSync(path.join(tmpdir(), 'tsn-rust-ui-'));
        try
        {
            const name = path.basename(testCase.file, '.rs');
            for (const side of ['rustc', 'ours'])
            {
                mkdirSync(path.join(directory, side));
                cpSync(testCase.file, path.join(directory, side, `${name}.rs`));
            }
            const expected = reference(testCase, path.join(directory, 'rustc'));
            let accepted = true;
            let message;
            process.chdir(path.join(directory, 'ours'));
            try
            {
                const source = readFileSync(`${name}.rs`, 'utf8');
                if (testCase.flags.length)
                    throw new Error(`flags are not supported yet: ${testCase.flags.join(' ')}`);
                if (expected.executable)
                    buildRust(`${name}.rs`, name, toolchain);
                else
                    compileRust(source, `${name}.rs`, toolchain);
            }
            catch (error)
            {
                accepted = false;
                message = String(error.message ?? error).split('\n')[0].slice(0, 200);
            }
            let result;
            if (expected.accepted !== accepted)
                result = expected.accepted ? 'wrongly rejected' : 'wrongly accepted';
            else if (expected.executable)
                result = readFileSync(expected.executable).equals(readFileSync(path.join(directory, 'ours', name))) ? 'identical' : 'different bytes';
            else
                result = accepted ? 'accepted' : 'rejected';
            print(JSON.stringify({ test: relative, result, ...(message && result !== 'rejected' ? { message } : {}), ...(expected.error && !accepted ? { rustc: expected.error } : {}) }));
        }
        finally
        {
            process.chdir(root);
            if (!process.argv.includes('--keep'))
                rmSync(directory, { recursive: true, force: true });
        }
    }
}

async function main()
{
    if (process.env.TSN_RUST_UI_SHARD)
        return shard(JSON.parse(readFileSync(process.env.TSN_RUST_UI_SHARD, 'utf8')));
    if (!existsSync(suite))
        throw new Error('vendor/rust is missing: git submodule update --init vendor/rust');
    const limit = Number(argument('limit', Infinity));
    const cases = listTests(suite, argument('filter')).sort().flatMap(casesOf).slice(0, limit);
    const jobs = Number(argument('jobs', Math.max(1, cpus().length - 2)));
    mkdirSync(output, { recursive: true });
    const results = [];
    const started = Date.now();
    const shards = Array.from({ length: jobs }, (_, index) => cases.filter((_, position) => position % jobs === index));
    await Promise.all(shards.map((part, index) => new Promise(resolve =>
    {
        const list = path.join(output, `shard-${index}.json`);
        writeFileSync(list, JSON.stringify(part));
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env: { ...process.env, TSN_RUST_UI_SHARD: list }, stdio: ['ignore', 'pipe', 'inherit'] });
        let pending = '';
        child.stdout.on('data', data =>
        {
            pending += data;
            const lines = pending.split('\n');
            pending = lines.pop();
            for (const line of lines.filter(Boolean))
                results.push(JSON.parse(line));
        });
        child.on('close', code =>
        {
            const done = new Set(results.map(result => result.test));
            // a shard that crashed or hung: what it did not finish is a failure of this compiler
            for (const testCase of part)
            {
                const name = path.relative(suite, testCase.file) + (testCase.revision ? `#${testCase.revision}` : '');
                if (!done.has(name))
                    results.push({ test: name, result: 'crashed', message: `the shard ended with ${code}` });
            }
            rmSync(list, { force: true });
            resolve();
        });
    })));
    results.sort((a, b) => a.test < b.test ? -1 : 1);
    writeFileSync(path.join(output, 'results.jsonl'), results.map(result => JSON.stringify(result)).join('\n') + '\n');
    const count = {};
    for (const result of results)
        count[result.result] = (count[result.result] ?? 0) + 1;
    // (the measure is what rustc accepts: rejecting what it rejects says little while this compiler rejects most of Rust)
    const acceptedByRustc = (count.identical ?? 0) + (count.accepted ?? 0) + (count['different bytes'] ?? 0) + (count['wrongly rejected'] ?? 0);
    const rejectedByRustc = (count.rejected ?? 0) + (count['wrongly accepted'] ?? 0);
    const same = (count.identical ?? 0) + (count.accepted ?? 0);
    const percent = (part, whole) => `${(100 * part / Math.max(whole, 1)).toFixed(2)} %`;
    process.stdout.write(`${JSON.stringify(count)}\n`
        + `accepted by rustc: ${same} of ${acceptedByRustc} also accepted here, with the same bytes when built (${percent(same, acceptedByRustc)})\n`
        + `rejected by rustc: ${count.rejected ?? 0} of ${rejectedByRustc} also rejected here; ${count['wrongly accepted'] ?? 0} wrongly accepted\n`
        + `${count.skipped ?? 0} skipped, ${count.crashed ?? 0} crashed, ${((Date.now() - started) / 1000).toFixed(0)} s\n`);
}

await main();
