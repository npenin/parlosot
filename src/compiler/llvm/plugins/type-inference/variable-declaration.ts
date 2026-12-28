import { nativeTypeHeld } from '../structural-emit.js';
import type { VariableDeclaration } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { wasInferredEarly } from '../../../semantic/plugins/type-inference/_pending.js';
import { getInferredLLVMType } from './inferred-type.js';

export class LLVMTypeInferenceVariableDeclarationWalkerPlugin
    extends extendWalker<'llvmInferType', TypeInferenceContext<LLVMIRType, 'llvmInferType'>, LocatedASTNode, Located & VariableDeclaration<LLVMIRType>, LocatedASTNode>('llvmInferType',
        function (expression: LocatedASTNode): expression is Located & VariableDeclaration<LLVMIRType>
        {
            return 'statementKind' in expression && expression.statementKind === 'variable-declaration';
        },
        function (
            statement: Located & VariableDeclaration<LLVMIRType>,
            context: TypeInferenceContext<LLVMIRType, 'llvmInferType'>,
            walker
        )
        {
            if (wasInferredEarly(context as never, statement))
                return context.pass(statement);
            if (statement.initializer)
            {
                augmentResults(context, walker.llvmInferType(statement.initializer, context, walker))
            }

            const declaredType = statement.declaredType;
            let inferredType = getInferredLLVMType(context, statement)
                ?? (statement.initializer ? getInferredLLVMType(context, statement.initializer) : undefined)
                ?? declaredType;

            if (!inferredType)
                return context.reportRecoverableError('Could not infer type for variable declaration');

            if (typeof statement.name === 'string')
            {
                context.registerVariable({
                    name: statement.name,
                    type: inferredType,
                    mutable: !!statement.mutable,
                    exported: false,
                });
            }

            context.setType(statement, inferredType);
            // (into an `any`, some initializers keep their own type and are boxed where stored; see the semantic side)
            if (statement.initializer && !(statement as { keepsOwnType?: boolean }).keepsOwnType && !nativeTypeHeld(statement.initializer, context))
            {
                context.setType(statement.initializer, inferredType);
            }

            return context.pass(statement);
        })
{

}
