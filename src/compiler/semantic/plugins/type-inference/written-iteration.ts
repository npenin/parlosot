import type { AsExpression } from '../../../../parser/plugins/as-operator-plugin.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import type { Type } from './_types.js';
import { isIterationNote, partAt, pathTo, walkedElementOf, writtenIterationOf } from './_written-iteration.js';

type Noted = Located & AsExpression<Type<any>>;

/** A cast that carries what a value is iterated as stays in the tree, where another gives way to what it casts: the note names a part of it, found again when that part is replaced */
export class TypeInferenceWrittenIterationWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Noted, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>
        ('inferType',
            (node: LocatedASTNode): node is Noted => isIterationNote(node),
            (expression, context, walker) =>
            {
                const iteration = writtenIterationOf(expression);
                const named = iteration?.source ?? walkedElementOf(expression);
                const path = named && pathTo(expression.left, named);
                const inferred = walker.inferType(expression.left as LocatedASTNode, context, walker);
                augmentResults(context, inferred);
                if (!context.success)
                    return context;
                const left = (inferred.output ?? expression.left) as ExpressionLite;
                const part = path && partAt(left, path);
                Object.assign(expression, { left });
                if (iteration && part)
                    iteration.source = part;
                else if (part)
                    Object.assign(expression, { walkedElement: part });
                context.setType(expression, expression.right);
                return context.pass(expression as unknown as LocatedASTNode);
            },
            { precedence: 10 })
{ }
