import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { isHeldReference, type HeldReferenceExpression } from '../../../../parser/expressions/held-reference-expression.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { LLVMTypeInferenceAnalyzer } from '../type-inference.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { getInferredLLVMType } from './inferred-type.js';

export class LLVMTypeInferenceHeldReferenceWalkerPlugin
    extends extendWalker('llvmInferType', (expression: LocatedASTNode): expression is Located & HeldReferenceExpression => isHeldReference(expression),
        function (expression: Located & HeldReferenceExpression, context: LLVMTypeInferenceContext, walker: LLVMTypeInferenceAnalyzer): PipelineRunResult<LocatedASTNode>
        {
            augmentResults(context, walker.llvmInferType(expression.body as unknown as LocatedASTNode, context, walker));
            const reached = (expression.target as { source?: ExpressionLite }).source;
            if (reached && !context.getType(reached as never))
                augmentResults(context, walker.llvmInferType(reached as unknown as LocatedASTNode, context, walker));
            const inferredType = getInferredLLVMType(context, expression as never) ?? getInferredLLVMType(context, expression.body);
            if (inferredType)
                context.setType(expression as never, inferredType);
            return context;
        })
{ }
