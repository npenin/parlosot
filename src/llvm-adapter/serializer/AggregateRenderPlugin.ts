import type { PipelineContext, PipelineRunResult } from '../../index.js';
import type { LLVMIRExtractValue, LLVMIRFNeg, LLVMIRInsertValue, LLVMIRInvoke } from '../llvm-ir-ast.js';
import { BaseInstructionRenderPlugin } from './instruction-plugins.js';
import { attributeText, type LLVMNodeRenderer } from './types.js';

export class InvokeRenderPlugin extends BaseInstructionRenderPlugin<'invoke'>
{
    constructor() { super('invoke'); }
    handle(node: LLVMIRInvoke, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        const args = node.args.map((arg, index) => `${walker.renderType(arg.type)} ${attributeText(node.argAttributes?.[index])}${walker.renderValue(arg)}`).join(', ');
        return context.pass(`${node.result ? `%${node.result} = ` : ''}invoke ${walker.renderType(node.type)} ${walker.renderValue(node.func)}(${args}) to label %${node.normalLabel} unwind label %${node.unwindLabel}`);
    }
}

export class InsertValueRenderPlugin extends BaseInstructionRenderPlugin<'insertvalue'>
{
    constructor() { super('insertvalue'); }
    handle(node: LLVMIRInsertValue, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`%${node.result} = insertvalue ${walker.renderType(node.aggregate.type)} ${walker.renderValue(node.aggregate)}, ${walker.renderType(node.value.type)} ${walker.renderValue(node.value)}, ${node.index}`);
    }
}

export class ExtractValueRenderPlugin extends BaseInstructionRenderPlugin<'extractvalue'>
{
    constructor() { super('extractvalue'); }
    handle(node: LLVMIRExtractValue, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`%${node.result} = extractvalue ${walker.renderType(node.aggregate.type)} ${walker.renderValue(node.aggregate)}, ${node.index}`);
    }
}

export class FNegRenderPlugin extends BaseInstructionRenderPlugin<'fneg'>
{
    constructor() { super('fneg'); }
    handle(node: LLVMIRFNeg, context: PipelineContext<'llvm-serialize'>, walker: LLVMNodeRenderer): PipelineRunResult<string>
    {
        return context.pass(`%${node.result} = fneg ${walker.renderType(node.value.type)} ${walker.renderValue(node.value)}`);
    }
}
