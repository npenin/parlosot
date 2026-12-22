import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiskModuleCache } from '../shared/module-cache.js';
import type { ModuleRecord } from '../compiler/module-scheduler.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function withDirectory(run: (dir: string) => void): void
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-module-cache-'));
    try
    {
        run(dir);
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const table = (...paths: string[]) => new Map(paths.map(modulePath => [modulePath, {} as ModuleRecord]));

describe('DiskModuleCache', () =>
{
    it('keeps what IR holds and JSON does not', () => withDirectory(dir =>
    {
        const cache = new DiskModuleCache({ resumesAfter: 'inferType', handles: () => true, render: () => 'text', configuration: '', directory: path.join(dir, 'cache') });
        const source = path.join(dir, 'a.tsn');
        fs.writeFileSync(source, 'a');
        const output = { fields: new Map([['x', { kind: 'double' }]]), values: [NaN, Infinity, -Infinity, -0, 1.5] };
        const key = cache.key(source, table(source))!;
        cache.store(key, source, output, { loads: [['/b.tsn', 'last']], imports: {}, state: { 'foreign-functions': ['f'] } });

        const loaded = new DiskModuleCache({ resumesAfter: 'inferType', handles: () => true, render: () => 'text', configuration: '', directory: path.join(dir, 'cache') }).load(key, source)!;
        const restored = loaded.output as typeof output;
        assert.ok(restored.fields instanceof Map);
        assert.deepEqual(restored.fields.get('x'), { kind: 'double' });
        assert.equal(Number.isNaN(restored.values[0]), true);
        assert.deepEqual(restored.values.slice(1, 3), [Infinity, -Infinity]);
        assert.ok(Object.is(restored.values[3], -0));
        assert.deepEqual(loaded.effects.loads, [['/b.tsn', 'last']]);
        assert.deepEqual(loaded.effects.state, { 'foreign-functions': ['f'] });
    }));

    it('keys on the cached modules loaded so far, their order and sources', () => withDirectory(dir =>
    {
        const handles = (modulePath: string) => modulePath.endsWith('.tsn');
        const cache = (configuration = '') => new DiskModuleCache({ resumesAfter: 'inferType', handles, render: () => '', configuration, directory: dir });
        const [a, b, program] = ['a.tsn', 'b.tsn', 'main.ts'].map(name => path.join(dir, name)) as [string, string, string];
        for (const file of [a, b, program])
            fs.writeFileSync(file, file);

        const key = cache().key(a, table(program, a, b));
        assert.equal(cache().key(a, table(a, b)), key, 'the program is not part of the key');
        assert.notEqual(cache().key(a, table(program, b, a)), key, 'the order of the modules is');
        assert.notEqual(cache().key(a, table(program, a)), key, 'and which ones were loaded');
        assert.notEqual(cache('other').key(a, table(program, a, b)), key, 'and the configuration');
        fs.writeFileSync(b, 'changed');
        assert.notEqual(cache().key(a, table(program, a, b)), key, 'and their sources');
    }));
});

describe('cli: the runtime code from the module cache', () =>
{
    // what a killed build leaves: a module's dependencies are stored before it is, so any entry can be the missing one
    it('compiles the same whatever part of the cache is there', () => withDirectory(dir =>
    {
        // runtime modules that load one another while they are lowered (`Uint8Array` brings the typed arrays in)
        const source = path.join(dir, 'main.tsn');
        fs.writeFileSync(source, `
export function main(): i32
{
    const bytes = new Uint8Array(4);
    console.log(\`length \${bytes.subarray(1).length}\`);
    return 0 as i32;
}
`);
        const cache = path.join(dir, 'cache');
        const compile = (label: string): Record<string, string> =>
        {
            const output = path.join(dir, label);
            fs.mkdirSync(output);
            const run = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), source, '-o', path.join(output, 'out.ll'), '-c', path.join(repoRoot, 'compiler.config.json')],
                { cwd: dir, encoding: 'utf8', env: { ...process.env, PSOT_MODULE_CACHE_DIR: cache }, maxBuffer: 64 * 1024 * 1024 });
            assert.equal(run.status, 0, `${label} failed\n${run.stdout}\n${run.stderr}`);
            return Object.fromEntries(fs.readdirSync(output).map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')]));
        };

        const cold = compile('cold');
        const complete = path.join(dir, 'complete');
        fs.cpSync(cache, complete, { recursive: true });
        const entries = fs.readdirSync(complete).sort();
        assert.ok(entries.length > 1, 'nothing was cached');
        for (const [index, entry] of entries.entries())
        {
            fs.rmSync(cache, { recursive: true });
            fs.cpSync(complete, cache, { recursive: true });
            fs.rmSync(path.join(cache, entry));
            const built = compile(`without-${index}`);
            assert.deepEqual(Object.keys(built).sort(), Object.keys(cold).sort());
            for (const [name, text] of Object.entries(cold))
                assert.ok(built[name] === text, `${name} changed when only ${entry} was not cached`);
        }
    }));

    it('compiles the same as without it, without emitting the runtime again', () => withDirectory(dir =>
    {
        const source = path.join(dir, 'main.tsn');
        fs.writeFileSync(source, `
export function main(): i32
{
    const values = [3, 1, 2].map(v => v * 2);
    console.log(\`\${values.join(',')} \${JSON.stringify({ n: values.length })}\`);
    return 0 as i32;
}
`);
        const compile = (label: string, ...extra: string[]) =>
        {
            const output = path.join(dir, label);
            fs.mkdirSync(output);
            const run = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), source, '-o', path.join(output, 'out.ll'), '-c', path.join(repoRoot, 'compiler.config.json'), ...extra],
                { cwd: dir, encoding: 'utf8', env: { ...process.env, PSOT_MODULE_CACHE_DIR: path.join(dir, 'cache') }, maxBuffer: 64 * 1024 * 1024 });
            assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
            const files = Object.fromEntries(fs.readdirSync(output).map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')]));
            return { files, log: run.stdout };
        };

        const reference = compile('reference', '--no-cache');
        const cold = compile('cold');
        const warm = compile('warm');
        assert.ok(Object.keys(reference.files).length > 3);
        for (const result of [cold, warm])
            assert.deepEqual(result.files, reference.files);
        const runtimeEmits = (log: string) => log.split('\n').filter(line => /starting phase emit on .*ecmascript-base/.test(line)).length;
        assert.ok(runtimeEmits(cold.log) > 0);
        assert.equal(runtimeEmits(warm.log), 0, 'the runtime modules were emitted again');
    }));
});
