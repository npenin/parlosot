import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tagStrings } from '../compiler/llvm/string-tags.js';
import { jsValueType, type LLVMIRInstruction, type LLVMIRModule, type LLVMIRType, type LLVMIRValue } from '../llvm-adapter/llvm-ir-ast.js';

const stringType: LLVMIRType = { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } };
const value = (type: LLVMIRType): LLVMIRValue => ({ kind: 'ssa', name: 'v', type });

describe('string tags', () =>
{
    /** the instructions after the pass of a function that passes a `argument` to a `parameter` */
    const passing = (parameter: LLVMIRType, argument: LLVMIRType) =>
    {
        const instructions: LLVMIRInstruction[] = [{ kind: 'call', func: { kind: 'var', name: '@take', type: parameter }, args: [value(argument)], type: { kind: 'void' } }];
        const main = { kind: 'function', name: 'main', returnType: { kind: 'void' }, parameters: [], blocks: [{ instructions }] };
        const take = { kind: 'function', name: 'take', returnType: { kind: 'void' }, parameters: [{ name: 'x', type: parameter }], blocks: [] };
        const module = { functions: [take, main] } as unknown as LLVMIRModule;
        tagStrings(module);
        return module.functions[1]!.blocks[0]!.instructions.map(instruction => instruction.kind === 'cast' ? instruction.op : instruction.kind === 'binop' ? instruction.op : instruction.kind);
    };

    it('clears the tag where a slot is passed as a `string` without a conversion', () =>
    {
        assert.deepEqual(passing(stringType, jsValueType), ['ptrtoint', 'and', 'inttoptr', 'call']);
    });

    it('tags a `string` passed as a slot, unless it is the null word', () =>
    {
        assert.deepEqual(passing(jsValueType, stringType), ['ptrtoint', 'icmp', 'zext', 'or', 'inttoptr', 'call']);
    });

    const object = (name: string): LLVMIRType => ({ kind: 'ptr', to: { kind: 'struct', name: `class.${name}`, fields: new Map() } });

    it('tags a `string` passed as an object, which is how a parameter typed `X & any` is declared', () =>
    {
        assert.deepEqual(passing(object('JSObject'), stringType), ['ptrtoint', 'icmp', 'zext', 'or', 'inttoptr', 'call']);
    });

    it('clears the tag where another object type, which may hold one, becomes a `string`, and reads an object there as absent', () =>
    {
        assert.deepEqual(passing(stringType, object('ECMAScriptArray')), ['ptrtoint', 'and', 'and', 'icmp', 'select', 'inttoptr', 'call']);
    });

    it('leaves alone what stays on one side', () =>
    {
        assert.deepEqual(passing(stringType, stringType), ['call']);
        assert.deepEqual(passing(jsValueType, jsValueType), ['call']);
    });
});
