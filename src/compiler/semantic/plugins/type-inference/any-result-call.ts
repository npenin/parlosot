import { AsExpression } from '../../../../parser/plugins/as-operator-plugin.js';
import type { CallExpression } from '../../../../parser/expressions/index.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { TypeInferenceCallExpressionWalkerPlugin } from './call.js';
import { anyType, type Type } from './_types.js';
import { writtenCallOf } from './_written-call.js';

/**
 * A call whose result may be of any type, since the program may have put another function in the place of the method (`WrittenCall.anyResult`):
 * it is inferred as the method compiled for it, and read as `any`.
 */
function readAsAny(result: PipelineRunResult<LocatedASTNode>, expression: Located & CallExpression<any, any>, context: TypeInferenceContext<any>): PipelineRunResult<LocatedASTNode>
{
    const call = result.output ?? expression;
    if (!result.success || !writtenCallOf(call)?.anyResult)
        return result;
    const read = Object.assign(new AsExpression(call as unknown as ExpressionLite, anyType), { loc: expression.loc, readsResult: true });
    context.setType(read as unknown as ExpressionLite, anyType as Type<any>);
    return context.pass(read as unknown as LocatedASTNode);
}

/** infers calls, and reads the result as `any` where it has to be */
export function callWalkerPlugin(): TypeInferenceCallExpressionWalkerPlugin
{
    const calls = new TypeInferenceCallExpressionWalkerPlugin();
    const infer = calls.inferType.bind(calls);
    calls.inferType = (expression, context, walker, ...rest) => readAsAny(infer(expression, context, walker, ...rest) as PipelineRunResult<LocatedASTNode>, expression, context) as never;
    return calls;
}
