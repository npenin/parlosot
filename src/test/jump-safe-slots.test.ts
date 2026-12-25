/** Which stack slots a function that catches exceptions keeps in memory, on small IR functions. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { keepSlotsAcrossJumps } from '../compiler/llvm/jump-safe-slots.js';
import { i1Type, i32Type, llvmVoidType, type LLVMIRCall, type LLVMIRInstruction, type LLVMIRModule, type LLVMIRType, type LLVMIRValue } from '../llvm-adapter/llvm-ir-ast.js';

const pointer: LLVMIRType = { kind: 'ptr', to: i32Type };
const at = (name: string): LLVMIRValue => ({ kind: 'ssa', name, type: pointer });
const one: LLVMIRValue = { kind: 'const-int', value: 1, type: i32Type };
const condition: LLVMIRValue = { kind: 'const-bool', value: true, type: i1Type };

let register = 0;
const slot = (name: string): LLVMIRInstruction => ({ kind: 'alloca', result: name, type: i32Type });
const store = (name: string): LLVMIRInstruction => ({ kind: 'store', value: one, ptr: at(name) });
const load = (name: string): LLVMIRInstruction => ({ kind: 'load', result: `r${register++}`, type: i32Type, ptr: at(name) });
const label = (text: string): LLVMIRInstruction => ({ kind: 'label', text });
const br = (to: string): LLVMIRInstruction => ({ kind: 'br', label: to });
const either = (thenLabel: string, elseLabel: string): LLVMIRInstruction => ({ kind: 'condbr', condition, thenLabel, elseLabel });
const call = (name: string, args: LLVMIRValue[] = [], marks: Pick<LLVMIRCall, 'handler'> = {}): LLVMIRInstruction =>
    ({ kind: 'call', func: { kind: 'var', name, type: llvmVoidType }, args, type: llvmVoidType, ...marks });
const enter = (body: string, landing: string): LLVMIRInstruction[] => [call('begin', [], { handler: { enters: landing } }), call('twice'), either(body, landing), label(body)];
const leave = call('end', [], { handler: 'leaves' });
const ret: LLVMIRInstruction = { kind: 'ret' };

function moduleOf(instructions: LLVMIRInstruction[]): LLVMIRModule
{
    return {
        kind: 'module', name: 'm', globals: [], functions: [
            { kind: 'function', name: 'twice', returnType: i32Type, parameters: [], blocks: [], attributes: ['returns_twice'] },
            { kind: 'function', name: 'f', returnType: llvmVoidType, parameters: [], blocks: [{ kind: 'block', label: 'entry', instructions }] },
        ],
    };
}

/** the slots whose address the pass gives to an `asm`, which stands right after the last slot */
function chosen(instructions: LLVMIRInstruction[]): string[]
{
    const before = [...instructions];
    keepSlotsAcrossJumps(moduleOf(instructions));
    const taken = instructions.filter(instruction => instruction.kind === 'inlineasm');
    const slots = before.filter(instruction => instruction.kind === 'alloca').length;
    assert.deepEqual(instructions, [...before.slice(0, slots), ...taken, ...before.slice(slots)]);
    return taken.map(instruction => (instruction.args![0] as { name: string }).name).sort();
}

describe('the slots kept across a jump', () =>
{
    it('are the ones written in the protected code and read by the catching code', () =>
        assert.deepEqual(chosen([
            slot('both'), slot('inside'), slot('before'), slot('replaced'), slot('after'),
            store('both'), store('inside'), store('before'),
            ...enter('body', 'landing'),
            store('both'), store('inside'), load('inside'), store('replaced'), call('risky'), leave, br('done'),
            label('landing'), load('both'), load('before'), store('replaced'), load('replaced'), store('after'), load('after'), br('done'),
            label('done'), ret,
        ]), ['both']));

    it('include one read after the whole statement, on one path only', () =>
        assert.deepEqual(chosen([
            slot('x'), store('x'), ...enter('body', 'landing'), store('x'), call('risky'), leave, br('done'),
            label('landing'), either('sets', 'done'), label('sets'), store('x'), br('done'),
            label('done'), load('x'), ret,
        ]), ['x']));

    it('include one read in the next turn of a loop, not one set at the start of each turn', () =>
        assert.deepEqual(chosen([
            slot('count'), slot('fresh'), store('count'), br('loop'),
            label('loop'), store('fresh'), ...enter('body', 'landing'), load('count'), store('count'), load('fresh'), store('fresh'), call('risky'), leave, br('next'),
            label('landing'), br('next'),
            label('next'), either('loop', 'done'), label('done'), ret,
        ]), ['count']));

    it('follow the rethrow of an inner handler to the outer one', () =>
        assert.deepEqual(chosen([
            slot('outer'), slot('inner'), store('outer'), store('inner'),
            ...enter('body', 'landing'), ...enter('body2', 'landing2'), store('outer'), store('inner'), call('risky'), leave, leave, br('done'),
            label('landing2'), load('inner'), call('rethrow'), leave, br('done'),
            label('landing'), load('outer'), br('done'),
            label('done'), ret,
        ]), ['inner', 'outer']));

    it('do not include what is written once the handler is gone', () =>
        assert.deepEqual(chosen([
            slot('x'), store('x'), ...enter('body', 'landing'), call('risky'), leave, store('x'), load('x'), br('done'),
            label('landing'), load('x'), store('x'), br('done'),
            label('done'), load('x'), ret,
        ]), []));

    it('are written through an address in them', () =>
        assert.deepEqual(chosen([
            slot('pair'),
            { kind: 'gep', result: 'part', type: i32Type, ptr: at('pair'), indices: [one] },
            { kind: 'cast', op: 'bitcast', result: 'seen', value: at('part'), toType: pointer },
            ...enter('body', 'landing'), store('seen'), call('risky'), leave, ret,
            // the store to a part before the read does not replace the whole
            label('landing'), store('part'), load('pair'), ret,
        ]), ['pair']));

    it('are written by a memcpy', () =>
        assert.deepEqual(chosen([
            slot('x'), ...enter('body', 'landing'),
            { kind: 'memcpy', dest: at('x'), src: { kind: 'var', name: 'data', type: pointer }, len: one, align: 4 },
            call('risky'), leave, ret, label('landing'), load('x'), ret,
        ]), ['x']));

    it('include every slot whose address goes elsewhere', () =>
        assert.deepEqual(chosen([
            slot('passed'), slot('stored'), slot('merged'), slot('own'), store('passed'), store('stored'), store('merged'), store('own'),
            { kind: 'store', value: at('stored'), ptr: { kind: 'var', name: 'global', type: pointer } } as LLVMIRInstruction,
            ...enter('body', 'landing'), call('risky', [at('passed')]), leave, br('done'),
            label('landing'), br('done'),
            label('done'), { kind: 'phi', result: 'which', type: pointer, incomings: [{ value: at('merged'), label: 'body' }, { value: at('merged'), label: 'landing' }] }, load('own'), ret,
        ]), ['merged', 'passed', 'stored']));

    it('are all of them when the handlers do not add up', () =>
        assert.deepEqual(chosen([slot('x'), store('x'), ...enter('body', 'landing'), leave, leave, ret, label('landing'), ret]), ['x']));

    it('are all of them when a loop enters handlers it does not leave', () =>
        assert.deepEqual(chosen([slot('x'), store('x'), br('loop'), label('loop'), ...enter('body', 'landing'), br('loop'), label('landing'), ret]), ['x']));

    it('change nothing in a function that catches nothing', () =>
    {
        const instructions = [slot('x'), store('x'), call('risky', [at('x')]), load('x'), ret];
        const module = moduleOf(instructions);
        const before = structuredClone(module);
        keepSlotsAcrossJumps(module);
        assert.deepEqual(module, before);
    });
});
