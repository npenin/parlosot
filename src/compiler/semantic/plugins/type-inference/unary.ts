import type { Type } from './_types.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { isHeldReference } from '../../../../parser/expressions/held-reference-expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { UnaryExpression } from '../../../../parser/expressions/unary-expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Operator } from './_types.js';
import { wrapNarrow } from './_narrowing.js';
import { narrowKeyOf } from '../../../plugins/serialize/index.js';
import { insertImplicitCast } from './_implicit-casts.js';

export class TypeInferenceUnaryExpressionWalkerPlugin

    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & UnaryExpression, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & UnaryExpression
        {
            return 'type' in expression && expression.type === ExpressionType.UnaryExpression;
        },

        function (
            expression: Located & UnaryExpression & { overloads?: Operator<any>[] },
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>
        )
        {
            const isResolvedImplicitCast = expression.operator === '<>'
                && expression.overloads?.length === 1
                && context.getType(expression.operand) !== undefined;
            if (!isResolvedImplicitCast)
            {
                const operandResult = walker.inferType(expression.operand as LocatedASTNode, context, walker);
                augmentResults(context, operandResult);
                // the operand may have been replaced (`Boolean(x)`, `(x as T)`)
                if (operandResult.success && operandResult.output && operandResult.output !== expression.operand as unknown)
                    (expression as { operand: unknown }).operand = operandResult.output;
            }

            if (!context.success)
                return context;

            const operandType = context.getType(expression.operand);

            let operator = expression.overloads?.length === 1
                ? expression.overloads[0]
                : context.findOverloadOf!(expression, expression.overloads ?? context.operators.getAllForSymbol(expression.operator), [expression.operand]) as Operator<any>

            if (!operator)
                return context.reportRecoverableError(`No operator could be found for ${expression.operator} ${JSON.stringify(operandType)}`, expression.loc)

            operator = context.resolveGenericOf!(operator, [expression.operand]);
            const convertedOperand = insertImplicitCast(
                expression.operand,
                operandType,
                operator.parameters[0]?.type,
                context,
            );
            let inferredExpression = expression;
            if (convertedOperand !== expression.operand)
            {
                inferredExpression = new UnaryExpression(convertedOperand, expression.operator) as typeof expression;
                inferredExpression.loc = expression.loc;
                inferredExpression.overloads = [operator];
            }

            // a node built by a rewrite (`Boolean(x)` -> `!!x`) has no overloads yet: emit looks the operator up there
            if (!inferredExpression.overloads?.length)
                inferredExpression.overloads = [operator];

            if (operator.replace)
            {
                const replaceHook = operator.replace as unknown as (context: unknown, operand: unknown) => ExpressionLite;
                const newExp = replaceHook(context, inferredExpression);
                // `x++` with a value only known at run time is typed like what it assigns, as `a op= b` is (binary.ts)
                const assignment = (isHeldReference(newExp) ? newExp.body : newExp) as unknown as { computes?: boolean; right: LocatedASTNode };
                if (assignment.computes)
                {
                    const walked = walker.inferType(assignment.right, context, walker);
                    augmentResults(context, walked);
                    if (!context.success)
                        return context;
                    assignment.right = walked.output ?? assignment.right;
                    const computed = context.getType(assignment.right as never)!;
                    context.setType(assignment as never, computed);
                    context.setType(newExp, computed);
                }

                if (newExp !== inferredExpression && !context.getType(newExp))
                    context.setType(newExp, operator.returnType ?? operator);

                return context.pass(newExp);
            }

            // narrow() gets the RAW operand type (possibly a NarrowType), not
            // widened — unlike the binary walker, which widens before calling
            // narrow. That's deliberate: `!` needs to SEE the operand's own
            // facts (via factsOf) to invert them, whereas an infix comparison
            // like === expects a plain value type to compare against.
            const narrowHook = (operator as { narrow?: (leftType: Type<any>, rightType: Type<any> | undefined, leftKey: PropertyKey | undefined, rightKey: PropertyKey | undefined) => Type<any> | undefined }).narrow;
            let narrowed: Type<any> | undefined = undefined;
            if (narrowHook)
                narrowed = narrowHook(context.getType(inferredExpression.operand)!, undefined, narrowKeyOf(inferredExpression.operand), undefined);

            context.setType(inferredExpression, narrowed ?? (operator.returnType ?? operator));

            return inferredExpression === expression ? context : context.pass(inferredExpression);
        }
    )
{
    static readonly operators: Operator<any>[] = []

}