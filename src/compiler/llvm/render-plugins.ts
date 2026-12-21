/** The plugins that write LLVM IR as text. They know no language: a backend of any language registers them. */
import { ModuleRenderPlugin } from '../../llvm-adapter/serializer/ModuleRenderPlugin.js';
import { FunctionRenderPlugin } from '../../llvm-adapter/serializer/FunctionRenderPlugin.js';
import { BlockRenderPlugin } from '../../llvm-adapter/serializer/BlockRenderPlugin.js';
import { GlobalRenderPlugin } from '../../llvm-adapter/serializer/GlobalRenderPlugin.js';
import { BinOpRenderPlugin } from '../../llvm-adapter/serializer/BinOpRenderPlugin.js';
import { ICmpRenderPlugin } from '../../llvm-adapter/serializer/ICmpRenderPlugin.js';
import { FCmpRenderPlugin } from '../../llvm-adapter/serializer/FCmpRenderPlugin.js';
import { AllocaRenderPlugin } from '../../llvm-adapter/serializer/AllocaRenderPlugin.js';
import { LoadRenderPlugin } from '../../llvm-adapter/serializer/LoadRenderPlugin.js';
import { StoreRenderPlugin } from '../../llvm-adapter/serializer/StoreRenderPlugin.js';
import { CallRenderPlugin } from '../../llvm-adapter/serializer/CallRenderPlugin.js';
import { RetRenderPlugin } from '../../llvm-adapter/serializer/RetRenderPlugin.js';
import { ExtractValueRenderPlugin, FNegRenderPlugin, InsertValueRenderPlugin, InvokeRenderPlugin } from '../../llvm-adapter/serializer/AggregateRenderPlugin.js';
import { AtomicRmwRenderPlugin } from '../../llvm-adapter/serializer/AtomicRmwRenderPlugin.js';
import { BranchRenderPlugin } from '../../llvm-adapter/serializer/BranchRenderPlugin.js';
import { CastRenderPlugin } from '../../llvm-adapter/serializer/CastRenderPlugin.js';
import { CatchRenderPlugin } from '../../llvm-adapter/serializer/CatchRenderPlugin.js';
import { CmpXchgRenderPlugin } from '../../llvm-adapter/serializer/CmpXchgRenderPlugin.js';
import { CommentRenderPlugin } from '../../llvm-adapter/serializer/CommentRenderPlugin.js';
import { CondBranchRenderPlugin } from '../../llvm-adapter/serializer/CondBranchRenderPlugin.js';
import { ExtractElementRenderPlugin } from '../../llvm-adapter/serializer/ExtractElementRenderPlugin.js';
import { FenceRenderPlugin } from '../../llvm-adapter/serializer/FenceRenderPlugin.js';
import { GepRenderPlugin } from '../../llvm-adapter/serializer/GepRenderPlugin.js';
import { InlineAsmRenderPlugin } from '../../llvm-adapter/serializer/InlineAsmRenderPlugin.js';
import { InsertElementRenderPlugin } from '../../llvm-adapter/serializer/InsertElementRenderPlugin.js';
import { LabelRenderPlugin } from '../../llvm-adapter/serializer/LabelRenderPlugin.js';
import { LandingPadRenderPlugin } from '../../llvm-adapter/serializer/LandingPadRenderPlugin.js';
import { MemCpyRenderPlugin } from '../../llvm-adapter/serializer/MemCpyRenderPlugin.js';
import { MemSetRenderPlugin } from '../../llvm-adapter/serializer/MemSetRenderPlugin.js';
import { PhiRenderPlugin } from '../../llvm-adapter/serializer/PhiRenderPlugin.js';
import { ResumeRenderPlugin } from '../../llvm-adapter/serializer/ResumeRenderPlugin.js';
import { SelectRenderPlugin } from '../../llvm-adapter/serializer/SelectRenderPlugin.js';
import { ShuffleVectorRenderPlugin } from '../../llvm-adapter/serializer/ShuffleVectorRenderPlugin.js';
import { SwitchRenderPlugin } from '../../llvm-adapter/serializer/SwitchRenderPlugin.js';
import type { LLVMRenderPlugin } from '../../llvm-adapter/serializer/types.js';
import { UnreachableRenderPlugin } from '../../llvm-adapter/serializer/UnreachableRenderPlugin.js';
import { LLVMNodeRenderEngine } from '../../llvm-adapter/serializer/core-renderer.js';

export function createInstructionRenderPlugins(): LLVMRenderPlugin[]
{
    return [
        new LLVMNodeRenderEngine(),
        new ModuleRenderPlugin(),
        new FunctionRenderPlugin(),
        new BlockRenderPlugin(),
        new GlobalRenderPlugin(),
        new BinOpRenderPlugin(),
        new ICmpRenderPlugin(),
        new FCmpRenderPlugin(),
        new AllocaRenderPlugin(),
        new LoadRenderPlugin(),
        new StoreRenderPlugin(),
        new CallRenderPlugin(),
        new InvokeRenderPlugin(),
        new InsertValueRenderPlugin(),
        new ExtractValueRenderPlugin(),
        new FNegRenderPlugin(),
        new RetRenderPlugin(),
        new BranchRenderPlugin(),
        new CondBranchRenderPlugin(),
        new PhiRenderPlugin(),
        new CastRenderPlugin(),
        new GepRenderPlugin(),
        new SelectRenderPlugin(),
        new UnreachableRenderPlugin(),
        new SwitchRenderPlugin(),
        new MemCpyRenderPlugin(),
        new MemSetRenderPlugin(),
        new AtomicRmwRenderPlugin(),
        new CmpXchgRenderPlugin(),
        new InlineAsmRenderPlugin(),
        new LandingPadRenderPlugin(),
        new ResumeRenderPlugin(),
        new CatchRenderPlugin(),
        new InsertElementRenderPlugin(),
        new ExtractElementRenderPlugin(),
        new ShuffleVectorRenderPlugin(),
        new FenceRenderPlugin(),
        new CommentRenderPlugin(),
        new LabelRenderPlugin(),
    ] as LLVMRenderPlugin[];
}
