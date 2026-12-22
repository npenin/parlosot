import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterModuleCounters, exitModuleCounters, nextInModule, type ModuleCounters } from '../pipeline/module-counters.js';
import { mapState, nestedMapState, registerCompilationState, restoreCompilationState, saveCompilationState, setState, valueState } from '../pipeline/compilation-state.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('module counters', () =>
{
    it('number each module from zero, nested modules included', () =>
    {
        const a: ModuleCounters = new Map();
        const b: ModuleCounters = new Map();
        enterModuleCounters(a);
        assert.equal(nextInModule('if'), 0);
        enterModuleCounters(b);
        assert.equal(nextInModule('if'), 0);
        assert.equal(nextInModule('if'), 1);
        exitModuleCounters(b);
        // `a` goes on where it was, whatever `b` counted
        assert.equal(nextInModule('if'), 1);
        assert.equal(nextInModule('while'), 0);
        exitModuleCounters(a);
        assert.throws(() => exitModuleCounters(a));
    });
});

describe('compilation state', () =>
{
    it('puts back what was saved, as often as asked', () =>
    {
        const map = new Map<string, number>([['shared', 1]]);
        const set = new Set<string>(['shared']);
        const nested = new Map<string, Map<string, number>>([['shared', new Map([['x', 1]])]]);
        let value = 1;
        registerCompilationState(mapState(map));
        registerCompilationState(setState(set));
        registerCompilationState(nestedMapState(nested));
        registerCompilationState(valueState(() => value, saved => value = saved));
        const saved = saveCompilationState();

        for (let round = 0; round < 2; round++)
        {
            map.set('program', 2);
            map.set('shared', 3);
            set.add('program');
            nested.get('shared')!.set('program', 2);
            nested.set('program', new Map());
            value = 5;
            restoreCompilationState(saved);
            assert.deepEqual([...map], [['shared', 1]]);
            assert.deepEqual([...set], ['shared']);
            assert.deepEqual([...nested.get('shared')!], [['x', 1]]);
            assert.equal(nested.has('program'), false);
            assert.equal(value, 1);
        }
    });
});

/** runs `cli --batch` on `programs` (name -> source), each written to its own `.ll` files; returns the text of every file, by program */
function batch(dir: string, label: string, programs: [string, string][], extra: string[] = []): { files: Record<string, string>[]; reports: { success?: boolean; job?: number }[] }
{
    const jobs: string[] = [];
    const outputs: string[] = [];
    for (const [index, [name, source]] of programs.entries())
    {
        const file = path.join(dir, `${name}.tsn`);
        fs.writeFileSync(file, source);
        const output = path.join(dir, `${label}-${index}`);
        fs.mkdirSync(output);
        outputs.push(output);
        jobs.push(JSON.stringify([file, '-o', path.join(output, extra.length ? 'program' : 'out.ll'), '--log', path.join(output, 'log.txt'), ...extra]));
    }
    const list = path.join(dir, `${label}.jsonl`);
    fs.writeFileSync(list, jobs.join('\n') + '\n');
    const run = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), '--batch', list, '-c', path.join(repoRoot, 'compiler.config.json')],
        { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const reports = run.stdout.split('\n').filter(line => line.startsWith('psot-batch ')).map(line => JSON.parse(line.substring('psot-batch '.length)));
    const files = outputs.map(output => Object.fromEntries(fs.readdirSync(output).filter(name => name.endsWith('.ll')).map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')])));
    assert.equal(run.status, 0, `batch failed\n${run.stdout}\n${run.stderr}\n${outputs.map(output => fs.readFileSync(path.join(output, 'log.txt'), 'utf8')).join('\n')}`);
    return { files, reports };
}

const first = `
class Shape { constructor(public size: number) { } area(): number { return this.size * this.size; } }
export function main(): i32
{
    const shapes = [new Shape(2), new Shape(3)];
    let total = 0;
    for (const shape of shapes)
        if (shape.size > 2)
            total += shape.area();
    console.log(\`total \${total}\`);
    return 0 as i32;
}
`;

// a class of the same name, of another shape: nothing of the first program may be seen
const second = `
class Shape { constructor(public name: string) { } describe(): string { return 'shape ' + this.name; } }
export function main(): i32
{
    let i = 0;
    while (i < 2) { console.log(new Shape('s' + i).describe()); i++; }
    return 0 as i32;
}
`;

describe('cli --batch', () =>
{
    it('compiles each program as it compiles alone', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-batch-'));
        try
        {
            const together = batch(dir, 'together', [['first', first], ['second', second], ['first', first]]);
            assert.deepEqual(together.reports.filter(report => report.job !== undefined).map(report => report.success), [true, true, true]);
            const alone = batch(dir, 'alone', [['second', second]]);

            // the same program twice in one process: the same files
            assert.deepEqual(Object.keys(together.files[2]!).sort(), Object.keys(together.files[0]!).sort());
            for (const [name, text] of Object.entries(together.files[0]!))
                assert.equal(together.files[2]![name], text, `${name} changed when compiled again`);
            // after another program, as in a process of its own
            assert.deepEqual(Object.keys(together.files[1]!).sort(), Object.keys(alone.files[0]!).sort());
            for (const [name, text] of Object.entries(alone.files[0]!))
                assert.equal(together.files[1]![name], text, `${name} depends on the program compiled before`);
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('builds programs that run', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-batch-'));
        try
        {
            batch(dir, 'native', [['first', first], ['second', second]], ['--arch', process.arch]);
            const run = (index: number) => spawnSync(path.join(dir, `native-${index}`, 'program'), { encoding: 'utf8' }).stdout;
            assert.equal(run(0), 'total 9\n');
            assert.equal(run(1), 'shape s0\nshape s1\n');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
