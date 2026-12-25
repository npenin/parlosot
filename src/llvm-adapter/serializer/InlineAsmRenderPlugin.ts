import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import type { LLVMNodeRenderer } from './types.js';


export class InlineAsmRenderPlugin extends BaseInstructionRenderPlugin<'inlineasm'>
{
    constructor() { super('inlineasm'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'inlineasm'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        let result = `call`;
        if (node.type)
            result += ` ${walker.renderType(node.type)}`;
        result += ` asm ${node.sideEffect ? 'sideeffect ' : ''}"${node.asm.replaceAll(/"/g, '\\"')}", "${node.constraints}"`;
        if (node.args && node.args.length > 0)
        {
            const args = node.args.map(arg => `${walker.renderType(arg.type)} ${walker.renderValue(arg)}`).join(', ');
            result += `(${args})`;
        }
        else if (node.sideEffect)
            result += '()';
        if (node.result)
            result = `%${node.result} = ${result}`;
        return context.pass(result);
    }
}
