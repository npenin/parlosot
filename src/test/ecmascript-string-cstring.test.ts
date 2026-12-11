import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('ECMAScriptString cstring conversion', () =>
{
    it('emits a NUL-terminated cstring for libc calls', () =>
    {
        const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
        const temporaryDirectory = mkdtempSync(join(tmpdir(), 'tsn-ecmascript-cstring-'));
        const sourceDirectory = mkdtempSync(join(repositoryRoot, '.ecmascript-cstring-test-'));
        const sourcePath = join(sourceDirectory, 'main.tsn');
        const outputPath = join(temporaryDirectory, 'output.ll');

        try
        {
            writeFileSync(sourcePath, `
import { puts } from 'std:libc';
import { ECMAScriptString } from '../src/compiler/plugins/ecmascript-base/string';
import { Uint8Array } from '../src/compiler/plugins/ecmascript-base/uint8array.js';

function printMessage(message: ECMAScriptString): i32 {
    return puts(message);
}

function main(): i32 {
    const message = new ECMAScriptString(new Uint8Array(0));
    puts(message);
    puts("hello " + "world");
    return 0 as i32;
}
`);

            const cliPath = join(repositoryRoot, 'dist/cli.js');
            const result = spawnSync(process.execPath, [
                '--enable-source-maps',
                cliPath,
                sourcePath,
                '-o',
                outputPath,
            ], { cwd: repositoryRoot, encoding: 'utf8' });

            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
            const llvm = readFileSync(outputPath, 'utf8');
            // (three for the C strings, one for the bytes of `new Uint8Array(0)`: the `TypedArray$u8` constructor is copied into this module)
            assert.equal((llvm.match(/call i8\* @calloc\(i32 %\w+, i32 1\)/g) ?? []).length, 4);
            assert.equal((llvm.match(/call i8\* @memcpy\(i8\* %\w+, i8\* %\w+, i32 %\w+\)/g) ?? []).length, 3);
            assert.equal((llvm.match(/call i32 @puts/g) ?? []).length, 3);
            // (two values: the twin of `concat` that takes both, without an array)
            assert.match(llvm, /call %class\.ECMAScriptString\* @ECMAScriptString\.concat2\(%class\.ECMAScriptString\* %\w+, %class\.ECMAScriptString\* %\w+\)/);
        }
        finally
        {
            rmSync(sourceDirectory, { recursive: true, force: true });
            rmSync(temporaryDirectory, { recursive: true, force: true });
        }
    });
});
