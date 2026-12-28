import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';

import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { i32Type, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { anyType, builtinValueType, classValueOf, type Type } from './_types.js';
import { isGlobalName, isJavaScriptModule } from './_javascript.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { resolveLaterInList } from './_later-in-list.js';
import { resolvePendingDeclaration, resolvePendingFunction } from './_pending.js';

export class TypeInferenceParameterExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & ParameterExpression<any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & ParameterExpression<any>
        {
            return 'type' in expression && expression.type === ExpressionType.ParameterExpression;
        },

        function (
            expression: Located & ParameterExpression<any>,
            context: TypeInferenceContext<any>,
            walker,
        )
        {
            // a variable of this function or block declared further down, used in a closure before it
            resolveLaterInList(context as never, expression.name, declaration => augmentResults(context, walker.inferType(declaration as LocatedASTNode, context, walker)));
            // a module-level variable declared further down: infer it now
            if (!context.lookupVariable(expression.name))
                resolvePendingDeclaration(context as never, expression.name, declaration => walker.inferType(declaration as LocatedASTNode, context, walker));
            resolvePendingFunction(context as never, expression.name, declaration => walker.inferType(declaration, context, walker));
            const variable = context.lookupVariable(expression.name);
            const marked = expression as { builtinValue?: string };
            if (marked.builtinValue)
            {
                if (!isGlobalName(context as never, marked.builtinValue))
                    delete marked.builtinValue;
                // in `.js` a built-in in value position is a value like any other; in `.tsn` only what expects `any` makes it one
                else if (isJavaScriptModule(context))
                {
                    context.setType(expression, anyType);
                    return context;
                }
                else if (!variable && !context.getType(expression))
                {
                    context.setType(expression, builtinValueType);
                    return context;
                }
            }
            let inferredType = variable?.type
                ?? context.getType(expression);
            // whether the name is that of a class declaration, here or in the module it is imported from
            let namesClass = !!(variable as { classBinding?: boolean } | undefined)?.classBinding;
            // an imported function or native constant is a lazy reference until it is used: as a value (`xs.map(f)`) its signature is what matters
            if (inferredType?.kind === 'typeRef' && inferredType.modulePath && inferredType.name && !inferredType.typeArgs?.length)
            {
                const exported = context.modules.get(inferredType.modulePath)?.output?.exports[inferredType.name];
                if (exported?.kind === 'function' || exported?.kind === 'native')
                    inferredType = exported;
                // (an exported `const a: A` is named `a`, its class `A`)
                else if (variable?.isExternal && !variable.mutable && exported?.kind === 'class' && exported.name === inferredType.name)
                {
                    inferredType = exported;
                    namesClass = true;
                    (variable as { classBinding?: boolean }).classBinding = true;
                }
            }
            // `TypedArray<u8>` (an instantiation expression): the class applied to its arguments
            const typeArgs = (expression as { typeArgs?: Type<any>[] }).typeArgs;
            if (inferredType && typeArgs && typeArgs.length)
                inferredType = context.resolveGenericOf!(inferredType, typeArgs);
            // the name of a plain class, where a value is expected, is the class itself and not an instance of it
            if (inferredType?.kind === 'class' && !inferredType.valueType && !inferredType.owned && !typeArgs?.length
                // (a runtime class like `Error` has no binding marked so: a constant that has its class's name is the class)
                && (namesClass || inferredType.name === expression.name && !variable?.mutable && !(variable as { isParameter?: boolean } | undefined)?.isParameter))
            {
                inferredType = classValueOf(inferredType);
                // said on the node too: what expects the value may retype it (`const held: any = A`)
                if (!inferredType.native && !inferredType.capturing)
                    (expression as { classValue?: string }).classValue = inferredType.classValue!.name;
            }
            if (!inferredType)
                context.reportRecoverableError(`Could not infer type for '${expression.name}'`, expression.loc)
            else
                context.setType(expression, inferredType);
            return context;
        })
{

}
