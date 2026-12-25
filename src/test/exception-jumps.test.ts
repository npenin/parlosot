/** `try` and `throw` use the jumps that leave the signal mask alone in every native output, and only there. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { masklessJumps } from '../shared/exception-jumps.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const has = (...tools: string[]): boolean => tools.every(tool => spawnSync(tool, ['--version']).status === 0);
const skipNative = !has('llc', 'clang') && 'needs llc and clang';
const plain = ['longjmp', 'setjmp'];
const maskless = ['_longjmp', '_setjmp'];

const source = `import { puts } from 'std:libc';
function risky(n: number): number { if (n > 2) { throw new Error("big"); } return n; }
export function main(): i32
{
    try { risky(1); risky(5); } catch (e) { puts(e.message); } finally { puts("finally"); }
    return 0 as i32;
}
`;

let dir = '';
before(() =>
{
    dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-exception-jumps-'));
    fs.writeFileSync(path.join(dir, 'main.tsn'), source);
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const compile = (...flags: string[]): void =>
{
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), ...flags, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
};
const run = (program: string): string => spawnSync(path.join(dir, program), { encoding: 'utf8' }).stdout;
/** the jumps a native file takes from the C library (Mach-O puts one more `_` before each name) */
const jumpsOf = (file: string): string[] => [...new Set([...spawnSync('nm', ['-u', file], { cwd: dir, encoding: 'utf8' }).stdout.matchAll(/(\w*jmp)\b/g)]
    .map(match => process.platform === 'darwin' ? match[1]!.slice(1) : match[1]!))].sort();

describe('the jumps of exceptions', () =>
{
    it('renames declarations and calls, keeps the attribute, and leaves text alone', () =>
    {
        assert.equal(masklessJumps([
            'declare i32 @setjmp(i8* %env) returns_twice;',
            '  %1 = call i32 @setjmp(i8* %0)',
            '  call void @longjmp(i8* %2, i32 1)',
            '@text = private constant [9 x i8] c"@setjmp(\\00"',
            '  call void @my_setjmp(i8* %2)',
        ].join('\n')), [
            'declare i32 @_setjmp(i8* %env) returns_twice;',
            '  %1 = call i32 @_setjmp(i8* %0)',
            '  call void @_longjmp(i8* %2, i32 1)',
            '@text = private constant [9 x i8] c"@setjmp(\\00"',
            '  call void @my_setjmp(i8* %2)',
        ].join('\n'));
    });

    for (const [name, flags] of [['with the collector', []], ['without it', ['--no-gc']], ['optimized', ['-O']], ['with no cache', ['--no-cache']]] as const)
        it(`an executable ${name}`, { skip: skipNative }, () =>
        {
            const output = `exe${flags.join('')}`;
            compile('main.tsn', '--arch', process.arch, ...flags, '-o', output);
            assert.deepEqual(jumpsOf(output), maskless);
            assert.equal(run(output), 'big\nfinally\n');
        });

    it('the programs of a batch', { skip: skipNative }, () =>
    {
        const job = (output: string): string => JSON.stringify([path.join(dir, 'main.tsn'), '--arch', process.arch, '-o', path.join(dir, output)]);
        fs.writeFileSync(path.join(dir, 'jobs.jsonl'), `${job('first')}\n${job('second')}\n`);
        compile('--batch', 'jobs.jsonl');
        for (const output of ['first', 'second'])
        {
            assert.deepEqual(jumpsOf(output), maskless);
            assert.equal(run(output), 'big\nfinally\n');
        }
    });

    it('an object', { skip: skipNative }, () =>
    {
        fs.writeFileSync(path.join(dir, 'mod.tsn'), `function risky(n: number): number { if (n > 2) { throw "big"; } return n; }
export function attempt(): i32 { try { risky(5); } catch (e) { return 1 as i32; } return 0 as i32; }
`);
        compile('mod.tsn', '--object', '-o', 'mod.o');
        assert.deepEqual(jumpsOf('mod.o'), maskless);
        fs.writeFileSync(path.join(dir, 'main.c'), '#include <stdio.h>\nint attempt(void);\nint main(void) { printf("%d\\n", attempt()); return 0; }\n');
        const link = spawnSync('clang', ['main.c', 'mod.o', '-lm', '-o', 'linked'], { cwd: dir, encoding: 'utf8' });
        assert.equal(link.status, 0, link.stderr);
        assert.equal(run('linked'), '1\n');
    });

    it('WebAssembly imports the plain pair', { skip: !has('llc', 'wasm-ld') && 'needs llc and wasm-ld' }, () =>
    {
        compile('main.tsn', '--arch', 'any', '-o', 'out.wasm');
        // (typed loosely: the DOM library, which declares `WebAssembly`, is not loaded)
        const wasm = (globalThis as any).WebAssembly;
        const imports: string[] = wasm.Module.imports(new wasm.Module(fs.readFileSync(path.join(dir, 'out.wasm')))).map((entry: { name: string }) => entry.name);
        assert.deepEqual(imports.filter(name => name.endsWith('jmp')).sort(), plain);
    });

    it('IR for no target in particular keeps the plain pair', () =>
    {
        const out = path.join(dir, 'ir');
        fs.mkdirSync(out);
        compile('main.tsn', '-o', path.join(out, 'out.ll'));
        const text = fs.readdirSync(out).map(name => fs.readFileSync(path.join(out, name), 'utf8')).join('\n');
        assert.deepEqual([...new Set([...text.matchAll(/@(\w*jmp)\(/g)].map(match => match[1]!))].sort(), plain);
    });
});
