/**
 * `flag && value` in value.tsn, where a `Value` is a class like another: a false `flag` leaves no value, not the byte of the flag in the place of a pointer.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/short-circuit-runtime-value.test.js
 */
import { it } from 'node:test';
import assert from 'node:assert';
import { valuePointer } from '../../compiler/llvm/plugins/value-emit.js';
import { emitAnd } from '../../compiler/plugins/operator-emit/logical.js';
import type { LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';

it('a flag is not stored where a value goes, in value.tsn', () =>
{
    const instructions: { kind: string; value?: LLVMIRValue }[] = [];
    let count = 0;
    // (the name of the file is what says that values are not boxed in it)
    const context = {
        options: { source: '/src/compiler/plugins/ecmascript-base/value.tsn' }, executedPhases: {}, currentBlock: { instructions },
        nextSSA: () => `%${++count}`, nextLabel: (name: string) => `${name}.${++count}`, getType: () => valuePointer, pass: (output: unknown) => ({ success: true, output }),
    };
    const operand = (name: string, type: LLVMIRValue['type']) => () => ({ success: true, output: { kind: 'ssa', name, type } });
    emitAnd(context as never, { left: operand('%flag', { kind: 'i1' }), right: operand('%value', valuePointer) } as never, { left: {}, right: {}, operator: '&&' } as never);
    const stored = instructions.filter(instruction => instruction.kind === 'store').map(instruction => instruction.value!);
    assert.deepStrictEqual(stored.map(value => value.kind), ['const-null', 'ssa']);
    assert.deepStrictEqual(stored.map(value => value.type), [valuePointer, valuePointer]);
});
