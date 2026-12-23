import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** what the compiler says about each program; one process compiles them all, and the runtime once */
function compileAll(sources: string[]): string[]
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

const native = 'native class U { n: number; constructor(n: number) { this.n = n; } go(): number { return this.n; } }';

/** each place on a line of its own: the error names the line */
const uses: [string, (type: string, value: string) => string][] = [
    ['parameter', (type, value) => `function look(p: ${type}) { return 1; }\nexport function main(): i32 {\nconsole.log(look(\n${value}));\nreturn 0 as i32; }`],
    ['optional parameter', (type, value) => `function look(p?: ${type}) { return 1; }\nexport function main(): i32 {\nconsole.log(look(\n${value}));\nreturn 0 as i32; }`],
    ['variable', (type, value) => `export function main(): i32 {\nconst before = 1;\nconst p: ${type} =\n${value};\nreturn 0 as i32; }`],
    ['return value', (type, value) => `export function main(): i32 { return 0 as i32; }\nexport function make(): ${type} {\nreturn (\n${value}); }`],
    ['field', (type, value) => `class H { p: ${type}; constructor(p: ${type}) { this.p = p; } }\nexport function main(): i32 {\nconst h = new H(\n${value});\nreturn 0 as i32; }`],
    ['array element', (type, value) => `export function main(): i32 {\nconst before = 1;\nconst a: (${type})[] = [\n${value}];\nreturn 0 as i32; }`],
];
const refused: [string, string, string, RegExp][] = [
    ['a native class instance', '{ go(): number }', 'new U(3)', /native class 'U' cannot be used as/],
    ['a regular expression', '{ test(x: string): boolean }', '/a/', /native class 'RegExp' cannot be used as/],
    ['a typed array', '{ indexOf(x: number): number }', 'new Uint8Array([1, 2, 3])', /native class '\w+' cannot be used as/],
];

describe('a native value no object type can hold', () =>
{
    for (const [kind, type, value, message] of refused)
        it(`${kind} is refused in every place, with its position`, () =>
        {
            const logs = compileAll(uses.map(([, program]) => `${native}\n${program(type, value)}`));
            uses.forEach(([place], index) =>
            {
                assert.match(logs[index]!, message, place);
                assert.match(logs[index]!, /program\d+\.tsn:5:\d+/, place);
                assert.doesNotMatch(logs[index]!, /Compilation successful/, place);
            });
        });

    it('a number is refused too', () =>
    {
        assert.throws(() => runProgram('export function main(): i32 { const p: { toFixed(n: number): string } = 5; return 0 as i32; }'), /primitive value cannot be used as/);
    });

    it('is a TypeError one can catch when it comes through `any`', () =>
    {
        const out = runProgram(`${native}
function field(p: { n: number }) { return p.n; }
function method(p: { go(): number }) { return p.go(); }
function length(p: { length: number }) { return p.length; }
function attempt(name: string, run: () => unknown): void
{
    try { run(); console.log(name, 'no error'); }
    catch (e) { console.log(name, e instanceof TypeError); }
}
export function main(): i32
{
    const u: any = new U(3);
    const bytes: any = new Uint8Array([1, 2, 3]);
    attempt('field', () => field(u));
    attempt('method', () => method(u));
    attempt('bytes', () => length(bytes));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'field true\nmethod true\nbytes true');
    });
});

describe('an object without the method its type declares', () =>
{
    it('is a TypeError one can catch, as in Node', () =>
    {
        const source = `
function look(p: { has(name: string): boolean }) { return p.has('a'); }
export function main(): i32
{
    const empty: any = {};
    try { look(empty); } catch (e) { console.log(e instanceof TypeError, (e as Error).message.includes('has')); }
    const number: any = { has: 1 };
    try { look(number); } catch (e) { console.log(e instanceof TypeError); }
    const list: any = [1];
    try { look(list); } catch (e) { console.log(e instanceof TypeError); }
    const pattern: any = /a/;
    try { look(pattern); } catch (e) { console.log(e instanceof TypeError); }
    const m: any = new Map<string, string>([['a', 'b']]);
    console.log(look(m));
    return 0 as i32;
}
`;
        assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
    });

    it('a number held as `any` has no members: they read undefined, and calling one is a TypeError', () =>
    {
        const out = runProgram(`
function read(p: { n?: number }) { return p.n === undefined; }
function call(p: { go(): number }) { return p.go(); }
export function main(): i32
{
    const five: any = 5;
    console.log(read(five));
    try { call(five); } catch (e) { console.log(e instanceof TypeError); }
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'true\ntrue');
    });
});
