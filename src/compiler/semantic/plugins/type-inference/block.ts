import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { BlockStatement, Statement } from '../../../../parser/statements/index.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { extendWalker, type PhaseSupport, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { inferList } from './_later-in-list.js';
import type { Type } from './_types.js';

export class TypeInferenceBlockStatementWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & BlockStatement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        (expression: LocatedASTNode): expression is Located & BlockStatement =>
        {
            return 'statementKind' in expression && expression.statementKind === 'block';
        },
        function (
            statement: Located & BlockStatement,
            context: TypeInferenceContext<Type<any>>,
            walker: TypeInferenceAnalyzer<any>
        ): PipelineRunResult<LocatedASTNode>
        {
            context.enterScope(statement);
            try
            {
                inferList(context as never, statement.statements, () =>
                {
                    for (const stmt of statement.statements)
                    {
                        augmentResults(context, walker.inferType(stmt as LocatedASTNode, context, walker));
                    }
                });
            } finally
            {
                context.exitScope(statement);
            }
            return context;
        })
{

}
