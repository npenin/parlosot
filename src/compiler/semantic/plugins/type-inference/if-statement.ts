import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { IfStatement, Statement } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { applyFacts, factsOf } from './_narrowing.js';

export class TypeInferenceIfStatementWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & IfStatement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>
        ('inferType', function (expression: LocatedASTNode): expression is Located & IfStatement
        {
            return 'statementKind' in expression && expression.statementKind === 'if';
        },
            function (
                statement: Located & (IfStatement),
                context: TypeInferenceContext<any>,
                walker: TypeInferenceAnalyzer<any>
            )
            {
                const conditionResult = walker.inferType(statement.condition, context, walker);
                augmentResults(context, conditionResult);
                if (conditionResult.success && conditionResult.output)
                    statement.condition = conditionResult.output as Located & ExpressionLite;

                // Narrowing now travels AS the condition's own type — see
                // _narrowing.ts. Whatever operator/plugin produced
                // statement.condition's type already folded its own facts
                // (and, for &&/||-shaped conditions, its operands' facts) in
                // via wrapNarrow, so this is just extraction, not detection.
                const facts = factsOf(context.getType(statement.condition));

                // ── then-branch: shadow narrowed types for its duration ────
                if (facts.length)
                    applyFacts(context, statement.thenBranch, facts, 'whenTrue');
                const thenNode = statement.thenBranch;
                try
                {
                    const thenResult = walker.inferType(statement.thenBranch, context, walker);
                    augmentResults(context, thenResult);
                    if (thenResult.success && thenResult.output)
                        statement.thenBranch = thenResult.output as Located & Statement;
                }
                finally
                {
                    // the scope was entered for the node as it was: a replaced node must not change which scope is left
                    if (facts.length)
                        context.exitScope(thenNode);
                }

                // ── else-branch, if present: same, with the complementary facts ──
                if (statement.elseBranch)
                {
                    if (facts.length)
                        applyFacts(context, statement.elseBranch, facts, 'whenFalse');
                    const elseNode = statement.elseBranch;
                    try
                    {
                        const elseResult = walker.inferType(statement.elseBranch, context, walker);
                        augmentResults(context, elseResult);
                        if (elseResult.success && elseResult.output)
                            statement.elseBranch = elseResult.output as Located & Statement;
                    }
                    finally
                    {
                        if (facts.length)
                            context.exitScope(elseNode);
                    }
                }
                // No else, but the then-branch always returns/throws: the
                // ONLY way execution reaches code after this if-statement is
                // via the false path, so whenFalse's facts apply to the
                // surrounding (still-current) scope from here on — this is
                // exactly your `if (separator === undefined) { return ...; }`
                // guard-clause case, narrowing `separator` for the rest of
                // the function body.
                else if (facts.length && blockAlwaysTerminates(statement.thenBranch))
                {
                    for (const fact of facts)
                    {
                        const existing = context.lookupVariable(fact.key);
                        context.registerVariable({
                            name: fact.key,
                            type: fact.whenFalse,
                            declaredType: existing?.declaredType ?? existing?.type,
                            mutable: existing?.mutable ?? false,
                            exported: false,
                        });
                    }
                }

                return context;
            }
        )
{
}

/** Conservative, sound-by-construction: only ever says "yes, this block
 *  definitely terminates" when it's certain — false in any ambiguous case,
 *  never the reverse. ADAPT: assumes statementKind values 'return'/'throw'/
 *  'continue'/'break'/'block'/'if', and a Block's statements live in
 *  `.statements` — adjust to your actual Statement AST. */
function blockAlwaysTerminates(stmt: Statement): boolean
{
    const s = stmt as any;
    switch (s.statementKind)
    {
        case 'return':
        case 'throw':
        case 'continue':
        case 'break':
            return true;
        // (`throw` is an operator: the statement is an expression)
        case 'expression':
            return s.expression?.operator === 'throw';
        case 'block':
            return s.statements.length > 0 && blockAlwaysTerminates(s.statements[s.statements.length - 1]);
        case 'if':
            return !!s.elseBranch && blockAlwaysTerminates(s.thenBranch) && blockAlwaysTerminates(s.elseBranch);
        default:
            return false;
    }
}