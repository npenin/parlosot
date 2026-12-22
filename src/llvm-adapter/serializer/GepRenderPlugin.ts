import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import type { LLVMNodeRenderer } from './types.js';


export class GepRenderPlugin extends BaseInstructionRenderPlugin<'gep'>
{
    constructor() { super('gep'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'gep'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        const indices = node.indices.map(idx => `${walker.renderType(idx.type)} ${walker.renderValue(idx)}`).join(', ');
        return context.pass(`%${node.result} = getelementptr ${node.inbounds ? 'inbounds ' : ''}${walker.renderType(node.type)}, ${walker.renderType(node.ptr.type || { kind: 'ptr', to: node.type })} ${walker.renderValue(node.ptr)}, ${indices}`);
    }
}
