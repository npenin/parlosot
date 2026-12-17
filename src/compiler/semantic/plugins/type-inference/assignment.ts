import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { AssignmentExpression } from '../../../../parser/expressions/assignment-expression.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { isLLVMType, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { unknownType, type Type } from './_types.js';
import { contextualizeObjectLiteral } from './_implicit-casts.js';

export class TypeInferenceAssignmentExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & AssignmentExpression, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType', (expression: LocatedASTNode): expression is Located & AssignmentExpression =>
    {
        return 'type' in expression && expression.type === ExpressionType.AssignmentExpression;
    },
        function (
            expression: Located & AssignmentExpression,
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>
        ): PipelineRunResult<LocatedASTNode>
        {
            augmentResults(context, walker.inferType(expression.left as ExpressionLite as LocatedASTNode, context, walker));
            augmentResults(context, walker.inferType(expression.right as ExpressionLite as LocatedASTNode, context, walker));

            // `this.items = []`: an empty array literal takes the element type of its target
            const emptyArrayLiteral = expression.right as { newType?: string; init?: unknown[] };
            if (emptyArrayLiteral.newType === '[' && emptyArrayLiteral.init?.length === 0)
            {
                const targetType = context.getType(expression.left);
                if (targetType?.kind === 'typeRef' && targetType.typeArgs?.length)
                    context.setType(expression.right, targetType);
            }

            else
                contextualizeObjectLiteral(expression.right, context.getType(expression.left), context);

            const rightType = context.getType(expression.right);
            const leftType = context.getType(expression.left);

            context.setType(expression, rightType ?? leftType ?? unknownType);

            return context;
        })
{ }
