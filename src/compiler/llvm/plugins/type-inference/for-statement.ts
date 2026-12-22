import type { ExpressionLite } from '../../../../parser/expressions/expression.js';

import type { ForStatement, Statement } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { LLVMTypeInferenceAnalyzer } from '../type-inference.js';
import { i64Type, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { declarationsOf, hiddenByLoop } from '../../../../parser/helpers/declaration-group.js';
import type { PendingDeclarations } from '../../../semantic/plugins/type-inference/_pending.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../index.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import { getInferredLLVMType, getSemanticVariableType, lowerSemanticType } from './inferred-type.js';

export class LLVMTypeInferenceForStatementWalkerPlugin
    extends extendWalker<'llvmInferType', LLVMTypeInferenceContext, LocatedASTNode, Located & ForStatement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMTypeInferenceAnalyzer>
        ('llvmInferType', function (expression: LocatedASTNode): expression is Located & ForStatement
        {
            return 'statementKind' in expression && expression.statementKind === 'for';
        },
            function (
                statement: Located & (ForStatement),
                context: LLVMTypeInferenceContext,
                walker: LLVMTypeInferenceAnalyzer
            )
            {
                switch (statement.loopType)
                {
                    case 'for-in':
                        {
                            augmentResults(context, walker.llvmInferType(statement.object, context, walker));
                            const variableName = typeof statement.variable === 'string' ? statement.variable : undefined;
                            const inferredVariableType = variableName
                                ? getSemanticVariableType(context, statement, variableName)
                                : undefined;
                            const keyType = inferredVariableType?.kind === 'native'
                                ? inferredVariableType.native
                                : i64Type;

                            context.enterScope(statement);
                            try
                            {
                                context.registerVariable({
                                    name: statement.variable as string,
                                    type: { kind: 'native', native: keyType },
                                    mutable: true,
                                    exported: false,
                                });
                                augmentResults(context, walker.llvmInferType(statement.body, context, walker));
                            } finally
                            {
                                context.exitScope(statement);
                            }
                            return context;
                        }
                    case 'for-of':
                        {
                            augmentResults(context, walker.llvmInferType(statement.iterable, context, walker));
                            const iterableType = getInferredLLVMType(context, statement.iterable);
                            const variableName = typeof statement.variable === 'string' ? statement.variable : undefined;
                            // (the type the semantic phase gave the elements: the variable's own type at the end of the body may be narrowed by a `typeof` test in it)
                            const declaredElement = (statement as { elementType?: Type<LLVMIRType> }).elementType;
                            const loweredDeclared = declaredElement ? lowerSemanticType(declaredElement, context) : undefined;
                            const inferredVariableType = loweredDeclared
                                ?? (variableName ? getSemanticVariableType(context, statement, variableName) : undefined);
                            const elementType = inferredVariableType?.kind === 'native'
                                ? inferredVariableType.native
                                : resolveIterationType(iterableType);
                            if (!elementType)
                                return context.reportRecoverableError('Could not infer the for-of iteration variable type', statement.loc);

                            context.enterScope(statement);
                            try
                            {
                                context.registerVariable({
                                    name: statement.variable as string,
                                    type: { kind: 'native', native: elementType },
                                    mutable: true,
                                    exported: false,
                                });
                                augmentResults(context, walker.llvmInferType(statement.body, context, walker));
                            } finally
                            {
                                context.exitScope(statement);
                            }
                            return context;
                        }
                    case 'traditional':
                    default:
                    {
                        const hidden = hiddenByLoop(statement.initializer, context.currentScope.variables, (context as PendingDeclarations).pendingTopLevel);
                        for (const declaration of statement.initializer ? declarationsOf(statement.initializer) : [])
                            augmentResults(context, walker.llvmInferType(declaration, context, walker));
                        if (statement.condition)
                            augmentResults(context, walker.llvmInferType(statement.condition, context, walker));
                        if (statement.increment)
                            augmentResults(context, walker.llvmInferType(statement.increment, context, walker));
                        augmentResults(context, walker.llvmInferType(statement.body, context, walker));
                        hidden.restore();
                        return context;
                    }
                }
            }
        )
{
}

function resolveIterationType(
    iterableType: Type<LLVMIRType> | undefined
): LLVMIRType | undefined
{
    if (!iterableType)
    {
        return undefined;
    }

    if (iterableType.kind === 'native')
    {
        if (iterableType.native.kind === 'array')
        {
            return iterableType.native.elementType;
        }

        if (iterableType.native.kind === 'ptr' && iterableType.native.to.kind === 'array')
        {
            return iterableType.native.to.elementType;
        }
    }
    return undefined;
}
