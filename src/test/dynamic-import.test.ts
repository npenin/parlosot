import { describe, it } from 'node:test';
import assert from 'node:assert';

import { CallExpression } from '../parser/expressions/call-expression.js';
import { ConstantExpression } from '../parser/expressions/constant-expression.js';
import { DynamicImportPlugin } from '../parser/plugins/dynamic-import-plugin.js';
import { ParseContext, Parser, StringCursor } from '../parser/parser.js';
import { SingleQuotedStringPlugin } from '../parser/plugins/string-plugin.js';
import { DefaultPipelineContext } from '../pipeline/context.js';

import { ImportResolverAnalyzer, ImportResolverWalkPlugin, type ImportResolverContext } from '../compiler/semantic/plugins/resolve-import/root.js';
import { ExtensionLoader } from '../core/extension-loader/extension-loader.js';
import { ProgramWalkerPlugin } from '../compiler/semantic/plugins/statements/ProgramWalkerPlugin.js';
import { FunctionDeclarationWalkerPlugin } from '../compiler/semantic/plugins/statements/FunctionDeclarationWalkerPlugin.js';
import { BlockStatementWalkerPlugin } from '../compiler/semantic/plugins/statements/BlockStatementWalkerPlugin.js';
import { ReturnStatementWalkerPlugin } from '../compiler/semantic/plugins/statements/ReturnStatementWalkerPlugin.js';
import { ConstantWalkerPlugin } from '../compiler/semantic/plugins/expressions/constant-walker-plugin.js';

function createContext(mode: string): ParseContext
{
    const context = new ParseContext(import.meta.url);
    context.enterMode(mode);
    return context;
}

describe('Dynamic import parser plugin', () =>
{
    it('parses dynamic imports in expression mode', () =>
    {
        const parser = new Parser<string>();
        parser.registerPlugin(new DynamicImportPlugin());
        parser.registerPlugin(new SingleQuotedStringPlugin());
        const cursor = new StringCursor("import('module-name')");

        const result = parser.parseExpression(cursor, createContext('expressions'));

        assert.strictEqual(result.success, true, result.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
        assert.ok(result.output instanceof CallExpression);
        assert.strictEqual(((result.output as CallExpression<any, any>).method as any).value, 'import');
        assert.strictEqual((result.output as CallExpression<any, any>).arguments.length, 1);
        assert.strictEqual(cursor.eof, true);
    });

    it('parses imported types in type mode', () =>
    {
        const parser = new Parser<string>();
        parser.registerPlugin(new DynamicImportPlugin());
        parser.registerPlugin(new SingleQuotedStringPlugin());
        const cursor = new StringCursor("import('module-name').Widget");

        const result = parser.parseType(cursor, createContext('type'));

        assert.strictEqual(result.success, true);
        assert.strictEqual(result.output?.kind, 'typeRef');
        assert.strictEqual((result.output as any).name, 'Widget');
        assert.strictEqual((result.output as any).modulePath, 'module-name');
        assert.strictEqual(cursor.eof, true);
    });

    it('rejects import types without an exported type name', () =>
    {
        const parser = new Parser<string>();
        parser.registerPlugin(new DynamicImportPlugin());
        parser.registerPlugin(new SingleQuotedStringPlugin());

        const result = parser.parseType(new StringCursor("import('module-name')"), createContext('type'));

        assert.strictEqual(result.success, false);
        assert.match(result.diagnostics[0]?.message ?? '', /exported type name/);
    });

    it('resolves dynamic imports nested in the program tree', () =>
    {
        const source = '/virtual/root.ts';
        const compiledModules = new Map<string, any>([[source, {
            success: true,
            canContinue: true,
            diagnostics: [],
            executedPhases: {},
            output: { imports: {} }
        }]]);
        const options = { source, phases: ['resolveImport'], compiledModules } as any;
        const context = Object.assign(new DefaultPipelineContext('resolveImport'), {
            options,
            loader: new ExtensionLoader<any>()
        }) as ImportResolverContext<any>;
        context.loader.registerPlugin(new ImportResolverWalkPlugin() as any);
        context.loader.registerPlugin(new ProgramWalkerPlugin() as any);
        context.loader.registerPlugin(new FunctionDeclarationWalkerPlugin() as any);
        context.loader.registerPlugin(new BlockStatementWalkerPlugin() as any);
        context.loader.registerPlugin(new ReturnStatementWalkerPlugin() as any);
        context.loader.registerPlugin(new ConstantWalkerPlugin() as any);
        const dynamicCall = new CallExpression<any, any>(
            null as any,
            new ConstantExpression('import'),
            [new ConstantExpression('std:libc')],
            false
        );
        const program = {
            statementKind: 'program',
            statements: [{
                type: 'function-declaration',
                returnType: { kind: 'typeRef', name: 'printf', modulePath: 'std:libc' },
                body: {
                    statementKind: 'block',
                    statements: [{ statementKind: 'return', value: dynamicCall }]
                }
            }]
        } as any;

        const analyzer = new ImportResolverAnalyzer();
        analyzer.initialize(context.loader);
        const result = analyzer.resolveImport(program, context);

        assert.strictEqual(result.success, true, result.diagnostics.map(d => d.message).join('\n'));
        assert.deepStrictEqual(context.discoveredImports?.map(importInfo => ({
            importPath: importInfo.importPath,
            typeOnly: importInfo.imports[0]?.typeOnly ?? false
        })).sort((left, right) => Number(left.typeOnly) - Number(right.typeOnly)), [
            { importPath: 'std:libc', typeOnly: false },
            { importPath: 'std:libc', typeOnly: true }
        ]);
    });
});