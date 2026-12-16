import { classStructName } from '../../../semantic/plugins/type-inference/_inheritance.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';

import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { LLVMTypeInferenceAnalyzer } from '../type-inference.js';
import { i32Type, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { InstantiateExpression } from '../../../../parser/expressions/instantiate-expression.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { BuiltInTypes, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import { valuePointer } from '../value-emit.js';
import { getInferredLLVMType, getSemanticType, lowerSemanticType, registerSemanticIndexType } from './inferred-type.js';

export class LLVMTypeInferenceInstantiateExpressionWalkerPlugin
    extends extendWalker<'llvmInferType', LLVMTypeInferenceContext, LocatedASTNode, Located & InstantiateExpression, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMTypeInferenceAnalyzer>('llvmInferType',
        function (expression: LocatedASTNode): expression is Located & InstantiateExpression
        {
            return 'type' in expression && expression.type === ExpressionType.Instantiate;
        },

        function (
            expression: Located & InstantiateExpression,
            context: LLVMTypeInferenceContext,
            walker: LLVMTypeInferenceAnalyzer
        )
        {
            // `new v(..)`: no call of a function or class the program names, only values
            if ((expression as { dynamicNew?: boolean }).dynamicNew)
            {
                for (const read of [expression.callExpression.method, ...expression.callExpression.arguments])
                    augmentResults(context, walker.llvmInferType(read as ExpressionLite as Located & ExpressionLite, context, walker));
                const made = getSemanticType(context, expression);
                registerSemanticIndexType(context, made);
                const lowered = lowerSemanticType(made, context);
                context.setType(expression, { kind: 'native', native: lowered?.kind === 'native' ? lowered.native : valuePointer });
                return context;
            }
            augmentResults(context, walker.llvmInferType(expression.callExpression as ExpressionLite as Located & ExpressionLite, context, walker));

            const method = expression.callExpression.method;
            if ('type' in method && method.type === ExpressionType.ConstantExpression)
            {
                const className = String((method as { value?: unknown }).value);
                const semanticType = getSemanticType(context, expression.callExpression);
                registerSemanticIndexType(context, semanticType?.kind === 'typeRef'
                    ? semanticType
                    : BuiltInTypes[className as keyof typeof BuiltInTypes] as Type<LLVMIRType> | undefined);
                const classType: LLVMIRType = {
                    kind: 'ptr',
                    to: {
                        kind: 'struct',
                        name: classStructName(className),
                        fields: new Map<string, LLVMIRType>()
                    }
                };
                context.setType(expression, { kind: 'native', native: classType });
                return context;
            }

            const inferredType = getInferredLLVMType(context, expression)
                ?? getInferredLLVMType(context, expression.callExpression);
            if (!inferredType)
                return context.reportRecoverableError('Could not infer type for instantiation', expression.loc);
            context.setType(expression, inferredType);
            return context;
        })
{

}
