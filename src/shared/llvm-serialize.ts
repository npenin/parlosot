import type { LLVMIRModule, LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';
import { LLVMNodeRenderEngine } from '../llvm-adapter/serializer/index.js';
import { DefaultPipelineContext } from '../pipeline/context.js';
import type { PipelineRunResult } from '../pipeline/types.js';
import type { ExtensionLoader } from './extensions/extension-loader.js';

export function llvmSerialize(module: LLVMIRModule, loader: ExtensionLoader<LLVMIRType>): PipelineRunResult<string>
{

    const engine = new LLVMNodeRenderEngine();
    engine.initialize(loader);
    // createInstructionRenderPlugins().map(p=>engine.registerPlugin(engine));

    return engine['llvm-serialize'](module, new DefaultPipelineContext('llvm-serialize'));
}
