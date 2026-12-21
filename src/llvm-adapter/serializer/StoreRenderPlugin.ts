import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import type { LLVMNodeRenderer } from './types.js';


export class StoreRenderPlugin extends BaseInstructionRenderPlugin<'store'>
{
    constructor() { super('store'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'store'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`store ${walker.renderType(node.value.type || { kind: 'i32' })} ${walker.renderValue(node.value)}, ${walker.renderType(node.ptr.type || { kind: 'ptr', to: { kind: 'i32' } })} ${walker.renderValue(node.ptr)}${node.align ? `, align ${node.align}` : ''}`);
    }
}
