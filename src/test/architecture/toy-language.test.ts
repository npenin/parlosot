/**
 * Architecture: a second language is only an extension. The toy language of `toy-language/extension.ts` compiles to
 * LLVM IR and runs, through the public entry points of the package, with none of the TypeScript extensions loaded.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Compiler, ExtensionLoader, llvmSerialize, Parser } from 'compiler';
import { createToyBackend, ToyExtension } from './toy-language/extension.js';

const source = `
; squares and sums
(def square (x) (* x x))
(print (+ (square 4) 2 (- 10 3)))
`;

function compile(text: string): string
{
    const loader = new ExtensionLoader<any>();
    loader.registerExtension(ToyExtension);
    loader.registerExtension(createToyBackend());
    const compiler = new Compiler<any, any>({ loader });
    loader.registerPlugin(new Parser(compiler.options));
    const result = compiler.compile(text);
    assert.equal(result.success, true, result.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
    const rendered = llvmSerialize(result.output as any, loader);
    assert.equal(rendered.success, true, rendered.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
    return rendered.output!;
}

function hasClang(): boolean
{
    try
    {
        execFileSync('clang', ['--version'], { stdio: 'ignore' });
        return true;
    }
    catch
    {
        return false;
    }
}

describe('toy second language', () =>
{
    it('compiles to LLVM IR with its own extension only', () =>
    {
        const ir = compile(source);
        assert.match(ir, /define i32 @toy\.square\(i32 %x\)/);
        assert.match(ir, /define i32 @main\(/);
    });

    it('runs', { skip: hasClang() ? false : 'clang is not installed' }, () =>
    {
        const directory = mkdtempSync(path.join(tmpdir(), 'psot-toy-'));
        try
        {
            const ir = path.join(directory, 'toy.ll');
            const executable = path.join(directory, 'toy');
            writeFileSync(ir, compile(source));
            execFileSync('clang', ['-Wno-override-module', ir, '-o', executable], { stdio: 'pipe' });
            assert.equal(execFileSync(executable, { encoding: 'utf8' }), '25\n');
        }
        finally
        {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('uses only public plugin interfaces, with their types', { todo: 'see ROADMAP.md: the public entry points lack the plugin and IR types' }, () =>
    {
        assert.fail('`compiler` does not export ParserPlugin, ParseContext, StringCursor, Token, LLVMEmitPlugin, LLVMCodeGenContext or the LLVM IR types; '
            + 'no entry point gives an emit root and serializer without the TypeScript emit plugins');
    });
});
