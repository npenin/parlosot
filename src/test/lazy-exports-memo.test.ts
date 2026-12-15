/**
 * The declaration of a name an exports object builds from the module's program is built once: every use of an imported class asks the
 * module that declares it again, and declaring bound all its members each time (118 million calls, 99.7% repeats, in the self-compile).
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/lazy-exports-memo.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { lazyExports } from '../compiler/semantic/plugins/type-inference/_declare.js';

describe('lazyExports', () =>
{
    it('gives the same declaration for the same name', () =>
    {
        const program = { statements: [{ statementKind: 'interface-declaration', name: 'Shape', members: [], properties: [], methods: [] }] };
        const exports = lazyExports<Record<string, never>>({}, () => program as never);
        const first = exports.Shape;
        assert.ok(first, 'declared from the program');
        assert.strictEqual(exports.Shape, first);
    });

    it('declares a name of a program that came later', () =>
    {
        let program: { statements: unknown[] } = { statements: [] };
        const exports = lazyExports<Record<string, never>>({}, () => program as never);
        assert.strictEqual(exports.Shape, undefined);
        program = { statements: [{ statementKind: 'interface-declaration', name: 'Shape', members: [], properties: [], methods: [] }] };
        assert.ok(exports.Shape);
    });
});
