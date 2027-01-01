/**
 * Operator Precedence Tests
 * 
 * Tests Pratt parsing with correct operator precedence and associativity.
 * Run with: node --test dist/test/precedence.test.js
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert';

import { ParseContext, Parser, StringCursor } from '../parser/parser.js';
import { BaseExtension, CoreStatementsExtension, MathExtension, LogicExtension, TypeScriptExtension } from '../extensions/index.js';
import { BinaryExpression } from '../parser/expressions/binary-expression.js';
import { ExtensionLoader } from '../core/extension-loader/extension-loader.js';
import { DefaultPipelineContext } from '../pipeline/context.js';
import { formatAnalysisError } from '../pipeline/types.js';

// parser caches matches per (file, offset): every parse needs its own name
let parseCounter = 0;

function createExpressionParseContext(): ParseContext
{
    return new ParseContext(`memory:${++parseCounter}`);
}

describe('Operator Precedence', () =>
{
    let loader: ExtensionLoader<string>;
    let parser: Parser<string>;

    before(() =>
    {
        // Clear and register extensions
        loader = new ExtensionLoader();
        for (const ext of [BaseExtension, MathExtension, LogicExtension, CoreStatementsExtension, TypeScriptExtension])
        {
            loader.registerExtension(ext);
        }
        parser = new Parser({ loader });
        loader.registerPlugin(parser);
    });

    describe('Multiplication vs Addition', () =>
    {
        it('should parse 2 + 3 * 4 as 2 + (3 * 4)', () =>
        {
            const cursor = new StringCursor('2 + 3 * 4');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: BinaryExpression(2, +, BinaryExpression(3, *, 4))
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '*');
        });

        it('should parse 2 * 3 + 4 as (2 * 3) + 4', () =>
        {
            const cursor = new StringCursor('2 * 3 + 4');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: BinaryExpression(BinaryExpression(2, *, 3), +, 4)
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '*');
        });

        it('should parse 2 * 3 + 4 * 5 as (2 * 3) + (4 * 5)', () =>
        {
            const cursor = new StringCursor('2 * 3 + 4 * 5');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: BinaryExpression(BinaryExpression(2, *, 3), +, BinaryExpression(4, *, 5))
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '*');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '*');
        });
    });

    describe('Left Associativity', () =>
    {
        it('should parse 10 - 4 - 2 as (10 - 4) - 2', () =>
        {
            const cursor = new StringCursor('10 - 4 - 2');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: BinaryExpression(BinaryExpression(10, -, 4), -, 2)
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '-');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '-');
        });

        it('should parse 1 + 2 + 3 as (1 + 2) + 3', () =>
        {
            const cursor = new StringCursor('1 + 2 + 3');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: BinaryExpression(BinaryExpression(1, +, 2), +, 3)
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '+');
        });

        it('should parse 8 / 4 / 2 as (8 / 4) / 2', () =>
        {
            const cursor = new StringCursor('8 / 4 / 2');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: BinaryExpression(BinaryExpression(8, /, 4), /, 2)
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '/');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '/');
        });
    });

    describe('Comparison and Logical Operators', () =>
    {
        it('should parse 1 + 2 == 3 as (1 + 2) == 3', () =>
        {
            const cursor = new StringCursor('1 + 2 == 3');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Comparison has lower precedence than addition
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '==');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '+');
        });

        it('should parse 1 < 2 && 3 < 4 correctly', () =>
        {
            const cursor = new StringCursor('1 < 2 && 3 < 4');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // && has lower precedence than <
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '&&');
            assert.ok(ast.left instanceof BinaryExpression);
            assert.strictEqual((ast.left as BinaryExpression).operator, '<');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '<');
        });

        it('should parse a || b && c as a || (b && c)', () =>
        {
            const cursor = new StringCursor('1 || 2 && 3');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // && has higher precedence than ||
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '||');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '&&');
        });

        it('should parse a call argument `b = x === 1 || y === 2` with || above ===', () =>
        {
            // a lookup at the `||` made while parsing the right operand of `===` must not be reused with the lower precedence of the assignment
            const cursor = new StringCursor('p(b = x === 1 || y === 2)');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const call = result.output as unknown as { parameters?: unknown[]; arguments?: unknown[] };
            const assignment = (call.parameters ?? call.arguments)![0] as { right: BinaryExpression };
            assert.ok(assignment.right instanceof BinaryExpression);
            assert.strictEqual(assignment.right.operator, '||');
        });

        it('should parse `a?.b.c` as `(a?.b).c`', () =>
        {
            const cursor = new StringCursor('a?.b.c');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const outer = result.output as unknown as { source: { optional?: boolean; source: { name?: string } }; optional?: boolean };
            assert.strictEqual(outer.optional, false);
            assert.strictEqual(outer.source.optional, true);
            assert.strictEqual(outer.source.source.name, 'a');
        });
    });

    describe('Complex Expressions', () =>
    {
        it('should handle multiple precedence levels', () =>
        {
            const cursor = new StringCursor('1 + 2 * 3 == 7');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            // Should be: (1 + (2 * 3)) == 7
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '==');

            const leftExpr = ast.left as BinaryExpression;
            assert.ok(leftExpr instanceof BinaryExpression);
            assert.strictEqual(leftExpr.operator, '+');
            assert.ok(leftExpr.right instanceof BinaryExpression);
            assert.strictEqual((leftExpr.right as BinaryExpression).operator, '*');
        });
    });

    describe('Assignment Operators', () =>
    {
        it('should parse compound arithmetic assignment: a += 2', () =>
        {
            const cursor = new StringCursor('a += 2');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+=');
        });

        it('should parse logical assignment: a ||= b', () =>
        {
            const cursor = new StringCursor('a ||= b');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;


            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '||=');
        });

        it('should parse null-coalescing assignment: a ??= b', () =>
        {
            const cursor = new StringCursor('a ??= b');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;

            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '??=');
        });

        it('should keep assignment right-associative: a += b *= c', () =>
        {
            const cursor = new StringCursor('a += b *= c');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            if (!result.success)
                assert.fail(result.diagnostics.map(x => formatAnalysisError(x)).join('\n'));
            const ast = result.output;
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+=');

            const nested = ast.right as BinaryExpression;
            assert.ok(nested instanceof BinaryExpression);
            assert.strictEqual(nested.operator, '*=');
        });
    });
});
