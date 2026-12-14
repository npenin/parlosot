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
import type { SpreadExpression } from '../../../../parser/expressions/index.js';

export class TypeInferenceSpreadPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & SpreadExpression<any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType', (expression: LocatedASTNode): expression is Located & SpreadExpression<any> =>
    {
        return 'type' in expression && expression.type === 'spread';
    },
        function (
            expression: Located & SpreadExpression<any>,
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>
        ): PipelineRunResult<LocatedASTNode>
        {

            const inner = walker.inferType(expression.source, context, walker);
            augmentResults(context, inner);
            // an operand its inference rewrites (`...(a ?? [])` becomes a conditional) is replaced in the spread
            if (inner.output)
                expression.source = inner.output as Located & ExpressionLite;

            context.setType(expression, context.getType(expression.source)!);

            // the spread node stays the argument: a caller that writes this result back would otherwise drop the `...`
            return context.pass(expression as unknown as LocatedASTNode);
        })
{ }
