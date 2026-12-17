import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { IfStatement, Statement } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { applyFacts, factsOf } from './_narrowing.js';
import type { Type } from './_types.js';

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

                // `if (typeof x !== 'string') x = x.name;`: both ways out leave `x` a string

                else if (facts.length)
                {
                    const assigned = lastAssignment(statement.thenBranch);
                    for (const fact of facts)
                    {
                        if (assigned?.name !== fact.key)
                            continue;
                        // (only a primitive: joining two object types would need a union the backend has not seen)
                        const kind = primitiveKind(fact.whenFalse);
                        if (!kind || primitiveKind(context.getType(assigned.value)) !== kind)
                            continue;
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

/** the variable a branch assigns last, with the expression it gives it */
function lastAssignment(branch: Statement): { name: string; value: ExpressionLite } | undefined
{
    const block = branch as { statementKind?: string; statements?: Statement[] };
    const last = (block.statementKind === 'block' ? block.statements?.[block.statements.length - 1] : branch) as { statementKind?: string; expression?: ExpressionLite } | undefined;
    if (last?.statementKind !== 'expression' || last.expression?.type !== ExpressionType.AssignmentExpression)
        return undefined;
    const { left, right } = last.expression as unknown as { left: ExpressionLite & { name?: unknown }; right: ExpressionLite };
    return typeof left.name === 'string' ? { name: left.name, value: right } : undefined;
}

/** `string`, `number` or `boolean` when every value of the type is one; undefined for anything else */
function primitiveKind(type: Type<any> | undefined): string | undefined
{
    switch (type?.kind)
    {
        case 'primitive': return type.name === 'string' || type.name === 'number' || type.name === 'boolean' ? type.name : undefined;
        case 'literal': return primitiveKind(type.parent);
        case 'class': return type.name === 'String' ? 'string' : undefined;
        default: return undefined;
    }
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