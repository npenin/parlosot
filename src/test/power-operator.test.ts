/**
 * Power Operator Extension Tests
 * 
 * Tests the power operator (**) extension with right associativity.
 * Run with: node --test dist/test/power-operator.test.js
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert';

import { ParseContext, Parser, StringCursor } from '../parser/parser.js';
import { BaseExtension, MathExtension } from '../extensions/index.js';
import { BinaryExpression } from '../parser/expressions/binary-expression.js';
import { InfixPlugin } from '../parser/plugins/infix-plugin.js';
import { ExtensionLoader } from '../core/extension-loader/extension-loader.js';
import { DefaultPipelineContext } from '../pipeline/context.js';
import { numberType } from '../compiler/semantic/plugins/type-inference/_types.js';

// /**
//  * Test-local power operator plugin
//  * Mirrors the extension but lives within src for testability
//  */
// class TestPowerOperatorPlugin extends InfixPlugin
// {
//     constructor()
//     {
//         super('**', 30, 'right');
//     }
// }

// parser caches matches per (file, offset): every parse needs its own name
let parseCounter = 0;

function createExpressionParseContext(): ParseContext
{
    return new ParseContext(`memory:${++parseCounter}`);
}

describe('Power Operator (**)', () =>
{
    let loader: ExtensionLoader<string>;
    let parser: Parser<string>;

    before(() =>
    {
        // Clear and register extensions
        loader = new ExtensionLoader();

        loader.registerExtension(BaseExtension);
        loader.registerExtension(MathExtension);

        // Register power operator extension
        // loader.registerPlugin(new TestPowerOperatorPlugin());
        loader.registerPlugin(parser = new Parser({ loader }));
        parser.options.operators?.register({
            operator: '**', precedence: 80, associativity: 'right',
            tokenType: 'operator',
            associative: true,
            commutative: false,
            distributive: false,
            kind: 'function',
            parameters: [{ name: 'left', type: numberType }, { name: 'right', type: numberType }],
            returnType: numberType,
            parsingModes: ['expressions'],
            type: 'infix',
            assignable: true,

        })
    });

    describe('Basic Power Operation', (ctx) =>
    {
        it('should parse 2 ** 3 as power expression', () =>
        {
            const cursor = new StringCursor('2 ** 3');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '**');
        });
    });

    describe('Precedence (Higher than Multiplication)', () =>
    {
        it('should parse 2 * 3 ** 4 as 2 * (3 ** 4)', () =>
        {
            const cursor = new StringCursor('2 * 3 ** 4');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            // ** has higher precedence than *
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '*');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '**');
        });

        it('should parse 1 + 2 ** 3 as 1 + (2 ** 3)', () =>
        {
            const cursor = new StringCursor('1 + 2 ** 3');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            // ** has higher precedence than +
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '+');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '**');
        });
    });

    describe('Right Associativity', () =>
    {
        it('should parse 2 ** 3 ** 2 as 2 ** (3 ** 2)', () =>
        {
            const cursor = new StringCursor('2 ** 3 ** 2');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            // Right associative: 2 ** (3 ** 2) = 2 ** 9 = 512
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '**');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '**');
        });

        it('should parse 2 ** 2 ** 2 as 2 ** (2 ** 2)', () =>
        {
            const cursor = new StringCursor('2 ** 2 ** 2');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            // Right associative: 2 ** (2 ** 2) = 2 ** 4 = 16
            // NOT: (2 ** 2) ** 2 = 4 ** 2 = 16 (same result, but tree structure differs)
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '**');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '**');
        });

        it('should parse 2 ** 1 ** 3 as 2 ** (1 ** 3)', () =>
        {
            const cursor = new StringCursor('2 ** 1 ** 3');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            // Right associative: 2 ** (1 ** 3) = 2 ** 1 = 2
            // If left associative: (2 ** 1) ** 3 = 2 ** 3 = 8
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '**');
            assert.ok(ast.right instanceof BinaryExpression);
            assert.strictEqual((ast.right as BinaryExpression).operator, '**');
        });

        it('should parse 4 ** 3 ** 2 ** 1 as 4 ** (3 ** (2 ** 1))', () =>
        {
            const cursor = new StringCursor('4 ** 3 ** 2 ** 1');
            const result = parser.parseExpression(cursor, createExpressionParseContext());
            const ast = result.output;

            // Fully right associative chain
            assert.ok(ast instanceof BinaryExpression);
            assert.strictEqual(ast.operator, '**');

            const inner1 = ast.right as BinaryExpression;
            assert.ok(inner1 instanceof BinaryExpression);
            assert.strictEqual(inner1.operator, '**');

            const inner2 = inner1.right as BinaryExpression;
            assert.ok(inner2 instanceof BinaryExpression);
            assert.strictEqual(inner2.operator, '**');
        });
    });
});
