import type { PhaseSupport, PipelineContext, SupportedWalk, TypedIsSupported } from '../../pipeline/types.js';

import type {
    LLVMIRBasicBlock,
    LLVMIRFunction,
    LLVMIRGlobal,
    LLVMIRInstruction,
    LLVMIRModule,
    LLVMIRType,
    LLVMIRValue,
} from '../llvm-ir-ast.js';

export type LLVMAstNode = LLVMIRModule | LLVMIRGlobal | LLVMIRFunction | LLVMIRBasicBlock | LLVMIRInstruction;

export interface LLVMRenderContext
{
    renderModule(module: LLVMIRModule): string;
    renderGlobal(global: LLVMIRGlobal): string;
    renderFunction(func: LLVMIRFunction): string;
    renderBlock(block: LLVMIRBasicBlock): string;
    renderInstruction(instruction: LLVMIRInstruction): string;
    renderType(type: LLVMIRType): string;
    renderValue(value: LLVMIRValue): string;
}

export interface LLVMRenderPlugin<TNode extends LLVMAstNode = LLVMAstNode>
    extends PhaseSupport<'llvm-serialize', PipelineContext<'llvm-serialize'>, LLVMAstNode, TNode, string, string, void, LLVMNodeRenderer>
{
}

export class LLVMRenderPlugin<TNode extends LLVMAstNode = LLVMAstNode>
    implements PhaseSupport<'llvm-serialize', PipelineContext<'llvm-serialize'>, LLVMAstNode, TNode, string, string, void, LLVMNodeRenderer>
{
    constructor(can: TypedIsSupported<'llvm-serialize', PipelineContext<'llvm-serialize'>, LLVMAstNode, TNode, string, string, void, LLVMNodeRenderer>,
        support: SupportedWalk<'llvm-serialize', PipelineContext<'llvm-serialize'>, LLVMAstNode, TNode, string, string, void, LLVMNodeRenderer>)
    {
        this['can_llvm-serialize'] = can;
        this['llvm-serialize'] = support;
    }
}

export interface LLVMNodeRenderer extends LLVMRenderContext,
    PhaseSupport<'llvm-serialize', PipelineContext<'llvm-serialize'>, LLVMAstNode, LLVMAstNode, string, string, void, LLVMNodeRenderer>
{
    // spelled out (it also comes from the mapped type `PhaseSupport`): the self-hosted compiler does not evaluate mapped types over template literal keys
    'llvm-serialize': SupportedWalk<'llvm-serialize', PipelineContext<'llvm-serialize'>, LLVMAstNode, LLVMAstNode, string, string, void, LLVMNodeRenderer>;
    // registerPlugin(plugin: LLVMRenderPlugin): void;
    // registerBasePlugin(plugin: LLVMRenderPlugin): void;
    // registerOverridePlugin(plugin: LLVMRenderPlugin): void;
}

/** attributes of a parameter, argument or result, with the space that follows them */
export function attributeText(attributes: string[] | undefined): string
{
    return attributes?.length ? attributes.join(' ') + ' ' : '';
}
