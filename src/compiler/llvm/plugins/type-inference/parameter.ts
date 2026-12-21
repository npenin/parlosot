import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';

import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { LLVMTypeInferenceAnalyzer } from '../type-inference.js';
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { getInferredLLVMType } from './inferred-type.js';
import { builtinNameTypeOf } from '../builtin-values.js';

export class LLVMTypeInferenceParameterExpressionWalkerPlugin
    extends extendWalker<'llvmInferType', LLVMTypeInferenceContext, LocatedASTNode, Located & ParameterExpression<any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMTypeInferenceAnalyzer>('llvmInferType',
        function (expression: LocatedASTNode): expression is Located & ParameterExpression<any>
        {
            return 'type' in expression && expression.type === ExpressionType.ParameterExpression;
        },

        function (
            expression: Located & ParameterExpression<any>,
            context: LLVMTypeInferenceContext,
        )
        {
            const variable = context.lookupVariable(expression.name);
            const builtin = builtinNameTypeOf(context, expression);
            const inferredType = builtin ? { kind: 'native' as const, native: builtin } : getInferredLLVMType(context, expression) ?? variable?.type;
            if (!inferredType)
                return context.reportRecoverableError(`Could not infer type for '${expression.name}'`, expression.loc);
            context.setType(expression, inferredType);
            return context;
        })
{

}
