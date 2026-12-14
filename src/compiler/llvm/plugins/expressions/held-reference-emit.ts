import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { isHeldReference, type HeldReferenceExpression } from '../../../../parser/expressions/held-reference-expression.js';
import { isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import { inlineArrayTypeOf } from '../parser/inline-array-emit.js';
import { isStructValue } from '../value-types.js';

type Part = LocatedASTNode & { type?: string; name?: unknown };

/**
 * The object and the key of the target are evaluated here, once (`context.precomputed`), and the body reads and writes
 * through those values. Constants (`.name`) and class names (`Class.field`) are not values. A part that is itself
 * storage (an inline array, a struct stored by value) is written through its address, so what is held is what it is
 * reached through.
 */
export class HeldReferenceEmitPlugin extends LLVMEmitPlugin<Located & HeldReferenceExpression>
{
    can_emit(node: LocatedASTNode, context: PipelineContext<any>): node is Located & HeldReferenceExpression
    {
        return context.currentPhase === 'emit' && isHeldReference(node);
    }

    emit(expression: Located & HeldReferenceExpression, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const held: object[] = [];
        try
        {
            const hold = (node: ExpressionLite): CompilerResult | undefined =>
            {
                if (!(node instanceof MemberExpression))
                    return undefined;
                for (const part of [node.source, node.member] as unknown as Part[])
                {
                    if (part.type === ExpressionType.ConstantExpression || part instanceof ParameterExpression && !context.lookupVariable(String(part.name)))
                        continue;
                    if (part instanceof MemberExpression && (inlineArrayTypeOf(part as never, context) || isStructValue(context.getType(part as never))))
                    {
                        const failed = hold(part as unknown as ExpressionLite);
                        if (failed)
                            return failed;
                        continue;
                    }
                    const result = walker.emit(part, context, walker);
                    if (!result.success || !isValue(result.output))
                        return result.success ? context.reportRecoverableError('Assignment target did not produce a value', part.loc) : result;
                    context.precomputed.set(part, result.output);
                    held.push(part);
                }
                return undefined;
            };
            return hold(expression.target) ?? walker.emit(expression.body as unknown as LocatedASTNode, context, walker);
        }
        finally
        {
            for (const part of held)
                context.precomputed.delete(part);
        }
    }
}
