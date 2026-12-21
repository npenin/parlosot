import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import { attributeText, type LLVMNodeRenderer } from './types.js';


export class CallRenderPlugin extends BaseInstructionRenderPlugin<'call'>
{
    constructor() { super('call'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'call'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        const args = node.args.map((arg, index) => `${walker.renderType(arg.type)} ${attributeText(node.argAttributes?.[index])}${walker.renderValue(arg)}`).join(', ');
        const result = `${walker.renderValue(node.func)}(${args})`;
        // a variadic callee has to be called through its whole type, or the extra arguments follow the wrong ABI
        let signature = '';
        const callee = node.func.type;
        if (callee.kind === 'function' && callee.parameters.length && callee.parameters[callee.parameters.length - 1]!.type.kind === 'vararg')
            signature = ` (${callee.parameters.map(parameter => parameter.type.kind === 'vararg' ? '...' : walker.renderType(parameter.type)).join(', ')})`;
        const call = `${node.tail ? 'tail ' : ''}call ${attributeText(node.returnAttributes)}${walker.renderType(node.type)}${signature} ${result}${node.attributes?.length ? ` ${node.attributes.join(' ')}` : ''}`;
        return context.pass(node.result ? `%${node.result} = ${call}` : call);
    }
}
