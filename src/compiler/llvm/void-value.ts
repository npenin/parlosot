/** What a call that gives nothing (`void`) is worth where a value is needed: `undefined`. */
import type { LocatedASTNode } from '../../shared/extensions.js';
import { i32Type, isValue, type LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from './codeGenContext.js';
import type { CompilerResult } from './emit-plugin.js';

/** the value `node` emitted; `undefined` when it emitted a call without one. Anything else without a value stays so */
export function valueOrUndefined(emitted: CompilerResult, node: unknown, context: LLVMCodeGenContext): CompilerResult
{
    if (!emitted.success || isValue(emitted.output) || (context.getType(node as LocatedASTNode as never) as { kind?: string } | undefined)?.kind !== 'void')
        return emitted;
    // (as the name `undefined` is written: identifier-emit.ts)
    return context.pass({ kind: 'const-int', value: -1, type: i32Type, undefinedLiteral: true } as unknown as LLVMIRValue);
}
