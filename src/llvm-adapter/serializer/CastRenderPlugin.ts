import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRInstruction } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import type { LLVMNodeRenderer } from './types.js';


export class CastRenderPlugin extends BaseInstructionRenderPlugin<'cast'>
{
    constructor() { super('cast'); }
    handle(node: Extract<LLVMIRInstruction, { kind: 'cast'; }>, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`%${node.result} = ${node.op}${node.nuw ? ' nuw' : ''} ${walker.renderType(node.value.type)} ${walker.renderValue(node.value)} to ${walker.renderType(node.toType)}`);
    }
}
