/**
 * `"a" + "b"` (string constants only) is joined while the program is lowered: one constant, no call of the runtime's `concat`.
 * A concatenation with anything that is not a constant still calls the runtime.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './selfhost/run-program.js';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

/** the IR of `main` for `body`, a program of `puts` calls, and the whole module's */
function mainIR(declarations: string, body: string): { main: string; module: string }
{
    const directory = mkdtempSync(join(repositoryRoot, 'tmp-concat-lowering-'));
    try
    {
        const sourcePath = join(directory, 'main.tsn');
        writeFileSync(sourcePath, `import { puts } from 'std:libc';\n${declarations}\nexport function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`);
        const outputPath = join(directory, 'out.ll');
        const result = spawnSync(process.execPath, [join(repositoryRoot, 'dist/cli.js'), sourcePath, '-c', join(repositoryRoot, 'compiler.config.json'), '-o', outputPath], { cwd: directory, encoding: 'utf8', maxBuffer: 1 << 28 });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const llvm = readFileSync(outputPath, 'utf8');
        const start = llvm.indexOf('define i32 @main(');
        assert.ok(start >= 0, 'main is defined');
        return { main: llvm.slice(start, llvm.indexOf('\n}\n', start)), module: llvm };
    }
    finally
    {
        rmSync(directory, { recursive: true, force: true });
    }
}

const concatCalls = (ir: string): number => (ir.match(/@ECMAScriptString\.concat/g) ?? []).length;

describe('constant string concatenation', () =>
{
    it('joins two literals into one constant', () =>
    {
        const ir = mainIR('', '    puts("hello " + "world");');
        assert.equal(concatCalls(ir.main), 0, ir.main);
        assert.match(ir.module, /hello world/);
    });

    it('joins a chain of three literals', () =>
    {
        const ir = mainIR('', '    puts("a" + "b" + "c");');
        assert.equal(concatCalls(ir.main), 0, ir.main);
        assert.match(ir.module, /abc/);
    });

    it('still calls the runtime when one side is not a constant', () =>
    {
        const ir = mainIR('function name(): string { return "x"; }', '    puts("a:" + name());');
        assert.ok(concatCalls(ir.main) > 0, ir.main);
    });

    it('gives the right text for a single literal, a chain, a variable and an any', () =>
    {
        const output = runProgram(`import { puts } from 'std:libc';
function value(): any { return 42; }
export function main(): i32
{
    const word = "mid";
    puts("one");
    puts("a" + "b" + "c");
    puts("<" + word + ">");
    puts("x" + "y" + word);
    puts("any:" + value());
    return 0 as i32;
}
`);
        assert.equal(output.trim(), 'one\nabc\n<mid>\nxymid\nany:42');
    });
});
