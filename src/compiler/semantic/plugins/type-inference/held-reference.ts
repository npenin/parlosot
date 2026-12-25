import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { isHeldReference, type HeldReferenceExpression } from '../../../../parser/expressions/held-reference-expression.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { unknownType } from './_types.js';

/** a held reference is what its body is (the target is inferred as part of the body, which holds the same node) */
export class TypeInferenceHeldReferenceWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & HeldReferenceExpression, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        (expression: LocatedASTNode): expression is Located & HeldReferenceExpression => isHeldReference(expression),
        function (expression: Located & HeldReferenceExpression, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode>
        {
            augmentResults(context, walker.inferType(expression.body as unknown as LocatedASTNode, context, walker));
            // (a body that does not hold what the target is reached through: `f(...xs)` where `f` takes nothing)
            const reached = (expression.target as { source?: ExpressionLite }).source;
            if (reached && !context.getType(reached))
                augmentResults(context, walker.inferType(reached as unknown as LocatedASTNode, context, walker));
            context.setType(expression as never, context.getType(expression.body) ?? unknownType);
            return context;
        })
{ }
