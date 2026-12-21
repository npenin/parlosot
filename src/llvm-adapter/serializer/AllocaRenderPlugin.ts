import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import type { LLVMNodeRenderer } from './types.js';


export class AllocaRenderPlugin extends BaseInstructionRenderPlugin<'alloca'>
{
    constructor() { super('alloca'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'alloca'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`%${node.result} = alloca ${walker.renderType(node.type)}${node.align ? `, align ${node.align}` : ''}`);
    }
}
