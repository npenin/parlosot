import type { LocatedASTNode, Located, ExpressionLite, ASTNode } from '../../../../index.js';
import { isHeldReference, type HeldReferenceExpression } from '../../../../parser/expressions/held-reference-expression.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { OwnershipContext, OwnershipAnalyzer } from '../../ownership.js';

export class OwnershipHeldReferenceWalkerPlugin
    extends extendWalker<'ownership', OwnershipContext<any>, LocatedASTNode, Located & HeldReferenceExpression
        , LocatedASTNode, LocatedASTNode, Located & (ExpressionLite), OwnershipAnalyzer<any>>('ownership',
            (expression: ASTNode): expression is Located & HeldReferenceExpression => isHeldReference(expression),
            function (expr: Located & HeldReferenceExpression, context: OwnershipContext<any>, walker: OwnershipAnalyzer<any>)
            {
                walker.ownership(expr.body as unknown as LocatedASTNode, context, walker);
                return context.pass(expr);
            })
{
}
