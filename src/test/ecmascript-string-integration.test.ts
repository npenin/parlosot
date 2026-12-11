/**
 * ECMAScript String Integration Tests
 * 
 * Tests the seamless integration of ECMAScriptString into the compiler.
 * Verifies that strings are properly compiled to LLVM IR with the ECMAScriptString type.
 * 
 * Run with: node --test dist/test/ecmascript-string-integration.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert';

import { Compiler, CompilationTarget, ExtensionLoader, type Extension, type CompilationOptions } from '../compiler/index.js';
import { BaseExtension, MathExtension, LogicExtension, CoreStatementsExtension, TypeScriptExtension, LLVMExtension } from '../extensions/index.js';
import { Parser } from '../parser/parser.js';
import { compileToLLVM as sharedCompileToLLVM } from '../shared/compile-to-llvm.js';
import { type LLVMIRModule, type LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';

// ============================================================================
// Setup
// ============================================================================

let loader: ExtensionLoader<LLVMIRType>;
let options: Partial<CompilationOptions<LLVMIRType>>;

before(() =>
{
    loader = new ExtensionLoader(undefined);
    // Register all extensions
    for (const ext of [BaseExtension, MathExtension, LogicExtension, CoreStatementsExtension, TypeScriptExtension, LLVMExtension as Extension<LLVMIRType>])
    {
        loader.registerExtension(ext)
    }

    const parser = new Parser<LLVMIRType>(options = {
        target: CompilationTarget.LLVM_IR,
        loader,
    });
    loader.registerPlugin(parser);
});

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Compiles source code to LLVM IR
 */
function compileToLLVM(source: string): string
{
    const compiler = new Compiler<LLVMIRType, LLVMIRModule>(options);

    const result = sharedCompileToLLVM(compiler, source, { failOnError: true });

    if (!result.success || !result.output)
        throw new Error(`Compilation failed: ${result.diagnostics.map(x => x.message).join(', ')}`);

    return result.output;
}

// ============================================================================
// Tests
// ============================================================================

describe('ECMAScript String Integration Tests', () =>
{

    it('should link ECMAScriptString support through string.ts import', () =>
    {
        const source = `
function main(): i32 {
    let msg = "hello";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);
        // string.ts is compiled as a module; its class layout shows up in the IR
        assert(llvm.includes('%class.ECMAScriptString = type'),
            'Should declare the ECMAScriptString class from string.ts');
        // (no `Uint8Array` any more: it is `TypedArray<u8>`, copied only into a module that uses it, and a string holds its bytes as a `ptr`)
    });

    it('should resolve the lazily injected string module during llvm type inference', () =>
    {
        const source = `
function main(): i32 {
    let msg = "hello";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        assert(llvm.includes('%class.ECMAScriptString = type'),
            'Should register the lazily injected string module for LLVM type inference');
        assert(llvm.includes('bitcast i8* ') && llvm.includes('to %class.ECMAScriptString*'),
            'Should allocate the string as an ECMAScriptString object');
    });

    it('should not inject hardcoded C string support declarations', () =>
    {
        const source = `
function main(): i32 {
    let msg = "test";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // String support should come from imported module, not hardcoded libc injection
        assert(!llvm.includes('declare i8* @malloc(i32)'), 'Should not hardcode malloc declaration');
        assert(!llvm.includes('declare i8* @memcpy(i8*, i8*, i32)'), 'Should not hardcode memcpy declaration');
    });

    it('should call string literal helper without defining it inline', () =>
    {
        const source = `
function main(): i32 {
    let msg = "test";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // literals are built inline as ECMAScriptString objects: no literal helper any more
        assert(!llvm.includes('__ecmascript_string_literal'),
            'Should not use the removed __ecmascript_string_literal helper');
        assert(llvm.includes('to %class.ECMAScriptString*'),
            'Should build an ECMAScriptString object inline');
    });

    it('should generate global string data for literals', () =>
    {
        const source = `
function main(): i32 {
    let msg = "hello world";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Check for global string data
        assert(llvm.includes('@ecmascript_string_data'), 'Should create global string data');
        assert(llvm.includes('constant [11 x i8]'), 'Should be a constant');
        assert(llvm.includes('c"hello world"'), 'Should contain the string literal');
    });

    it('should call string literal helper when creating strings', () =>
    {
        const source = `
function main(): i32 {
    let x = "example";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Check that the object is built inline: data copied with memcpy, then length stored
        assert(llvm.includes('@memcpy'), 'Should copy the literal bytes into a buffer');
        assert(llvm.includes('to %class.ECMAScriptString*'), 'Should build an ECMAScriptString object');
    });

    it('should handle multiple string literals', () =>
    {
        const source = `
function main(): i32 {
    let greeting = "Hello";
    let name = "World";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        //  Check that both strings are created
        const objects = (llvm.match(/to %class\.ECMAScriptString\*/g) || []).length;
        assert(objects >= 2, 'Should build at least 2 ECMAScriptString objects');

        // Check for both string data
        assert(llvm.includes('c"Hello"'), 'Should contain "Hello" literal');
        assert(llvm.includes('c"World"'), 'Should contain "World" literal');
    });

    it('should handle empty strings', () =>
    {
        const source = `
function main(): i32 {
    let empty = "";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Check that empty string is handled (zero-length constant)
        assert(llvm.includes('store i32 0, i32*'), 'Should store a zero length');
    });

    it('should handle strings with special characters', () =>
    {
        const source = `
function main(): i32 {
    let special = "\\n\\t\\r";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // The LLVM IR should contain the string data (escaped in LLVM format)
        assert(llvm.includes('@ecmascript_string_data'), 'Should create global string data');
        assert(llvm.includes('define i32 @main'), 'Should generate main function');
    });

    it('should generate valid LLVM IR for string arrays', () =>
    {
        const source = `
function main(): i32 {
    let s1 = "abc";
    let s2 = "defghij";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Check for properly sized arrays
        assert(llvm.includes('[3 x i8]') || llvm.includes('c"abc"'), 'Should have string with correct size');
        assert(llvm.includes('[7 x i8]') || llvm.includes('c"defghij"'), 'Should have string with correct size');
    });

    it('should preserve string literal values in global data', () =>
    {
        const source = `
function main(): i32 {
    let msg = "test message";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Verify the exact string is in the output
        assert(llvm.includes('c"test message"'),
            'Should preserve the exact string content in global data');
    });

    it('should generate helper call with correct LLVM types', () =>
    {
        const source = `
function main(): i32 {
    let s = "x";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Verify the copy has the right shape: i8* destination/source and i32 length
        assert(/call i8\* @memcpy\(i8\* %\d+, i8\* %\d+, i32 1\)/.test(llvm),
            'memcpy should copy i32 1 byte of i8* data');
        assert(llvm.includes('store i32 1, i32*'),
            'Should store the i32 length');
    });

    it('should integrate strings into variable declarations', () =>
    {
        const source = `
function main(): i32 {
    let greeting: string = "Hello, World!"+"";
    return 0 as i32;
}
`;

        const llvm = compileToLLVM(source);

        // Should compile without errors
        assert(llvm.includes('define i32 @main'), 'Should generate main function');
        assert(llvm.includes('%class.ECMAScriptString'), 'Should use the ECMAScriptString type');
        // assert(llvm.includes('%class.string'), 'Should use ECMAScriptString type');
    });
});
