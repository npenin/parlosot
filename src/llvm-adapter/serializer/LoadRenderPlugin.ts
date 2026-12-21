import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import type { LLVMNodeRenderer } from './types.js';


export class LoadRenderPlugin extends BaseInstructionRenderPlugin<'load'>
{
    constructor() { super('load'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'load'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`%${node.result} = load ${walker.renderType(node.type)}, ${walker.renderType(node.ptr.type || { kind: 'ptr', to: node.type })} ${walker.renderValue(node.ptr)}${node.align ? `, align ${node.align}` : ''}`);
    }
}
