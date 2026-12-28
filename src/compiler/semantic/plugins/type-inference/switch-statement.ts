import { inferList } from './_later-in-list.js';
import { TypeInferenceMemberExpressionWalkerPlugin } from './member.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Statement, SwitchStatement } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { narrowKeyOf } from '../../../plugins/serialize/index.js';
import { BinaryExpression } from '../../../../parser/expressions/binary-expression.js';
import { neverType, type Type } from './_types.js';
import { applyFacts, discriminantFact, widen, type NarrowingFact } from './_narrowing.js';
import { resolveDeclared } from './interface.js';
import { declareFromAnyModule } from './_declare.js';

/** `switch (x.kind) { case 'a': ... }`: inside a case body `x` is narrowed to the members whose `kind` can be 'a'. */
export class TypeInferenceSwitchStatementPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & SwitchStatement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>
        ('inferType', function (node: LocatedASTNode): node is Located & SwitchStatement
        {
            return 'statementKind' in node && node.statementKind === 'switch';
        },
            function (statement, context, walker)
            {
                const subject = walker.inferType(statement.expression, context, walker);
                augmentResults(context, subject);
                if (subject.success && subject.output)
                    (statement as { expression: ExpressionLite }).expression = subject.output as ExpressionLite;

                // a string subject cannot go to an LLVM `switch`: emit tests `subject === pattern` one after the other
                const subjectType = widen(context.getType(statement.expression));
                const conditionCases = isStringy(subjectType, context) || isBoxed(subjectType, context);
                (statement as { conditionCases?: boolean }).conditionCases = conditionCases;
                const key = narrowKeyOf(statement.expression);
                const dot = key?.lastIndexOf('.') ?? -1;

                const inferBody = (body: Statement[]) =>
                {
                    inferList(context as never, body, () =>
                    {
                        for (let i = 0; i < body.length; i++)
                        {
                            const r = walker.inferType(body[i]!, context, walker);
                            augmentResults(context, r);
                            // a statement (a block returns the context, whose output is whatever it inferred last)
                            if (r.success && r.output && 'statementKind' in (r.output as object))
                                body[i] = r.output as Statement;
                        }
                    });
                };

                // the kinds that reach the body: its own label and those of the clauses that run into it
                let reaching: (NarrowingFact<any> | undefined)[] = [];
                const switchClauses = statement.cases;
                for (let clauseIndex = 0; clauseIndex < switchClauses.length; clauseIndex++)
                {
                    const clause = switchClauses[clauseIndex]!;
                    // what the case says: a tree typed again finds the comparison below in `pattern`
                    const written = (clause as { writtenPattern?: Located & ExpressionLite }).writtenPattern ?? clause.pattern;
                    const pattern = walker.inferType(written, context, walker);
                    augmentResults(context, pattern);
                    const value = (pattern.success && pattern.output ? pattern.output : written) as Located & ExpressionLite;
                    (clause as { pattern: ExpressionLite }).pattern = value;

                    const lit = widen(context.getType(value));
                    if (conditionCases)
                    {
                        (clause as { writtenPattern?: ExpressionLite }).writtenPattern = value;
                        const comparison = Object.assign(new BinaryExpression(statement.expression as never, '===', value as never), { loc: value.loc });
                        const test = walker.inferType(comparison as never, context, walker);
                        augmentResults(context, test);
                        if (test.success)
                            (clause as { pattern: ExpressionLite }).pattern = (test.output ?? comparison) as ExpressionLite;
                    }
                    // (`switch (x?.kind)`: the key reads `x?.kind`, the narrowed value is `x`)
                    const baseKey = key?.slice(0, dot).replace(/\?$/, '') ?? '';
                    const fact = key && dot > 0 && lit
                        ? discriminantFact(baseKey, TypeInferenceMemberExpressionWalkerPlugin.lookupKeyType(baseKey, context), key.slice(dot + 1), lit, t => resolveDeclared(context, t), false)
                        : undefined;
                    reaching.push(fact);
                    const reached = anyOf(reaching);
                    if (clause.body.length > 0 && leaves(clause.body[clause.body.length - 1]!))
                        reaching = [];
                    // an empty body falls through to the next case: nothing to narrow
                    // every body has its own scope: a guard-clause narrowing in one case must not leak into the next
                    const scoped = clause.body.length > 0;
                    if (scoped)
                        applyFacts(context, clause as never, reached ? [reached] : [], 'whenTrue');
                    try
                    {
                        inferBody(clause.body);
                    }
                    finally
                    {
                        if (scoped)
                            context.exitScope(clause as never);
                    }
                }
                if (statement.defaultCase)
                {
                    const defaultScope = statement.defaultCase as never;
                    context.enterScope(defaultScope);
                    try
                    {
                        inferBody(statement.defaultCase);
                    }
                    finally
                    {
                        context.exitScope(defaultScope);
                    }
                }
                return context;
            }
        )
{
}

/** whether nothing runs from the end of `statement` into the next case */
function leaves(statement: Statement): boolean
{
    const written = statement as { statementKind?: string; statements?: Statement[] };
    if (written.statementKind === 'block' && written.statements?.length)
        return leaves(written.statements[written.statements.length - 1]!);
    return written.statementKind === 'break' || written.statementKind === 'return' || written.statementKind === 'throw' || written.statementKind === 'continue';
}

/** what holds when one of `facts` does (nothing, when one of them is not known) */
function anyOf(facts: (NarrowingFact<any> | undefined)[]): NarrowingFact<any> | undefined
{
    const first = facts[0];
    if (!first || facts.length === 1)
        return first;
    const members: Type<any>[] = [];
    for (const fact of facts)
    {
        if (!fact)
            return undefined;
        for (const member of fact.whenTrue.kind === 'union' ? fact.whenTrue.members : [fact.whenTrue])
            if (!members.includes(member) && !(member.kind === 'primitive' && member.name === neverType.name))
                members.push(member);
    }
    return { key: first.key, whenTrue: members.length === 1 ? members[0]! : { kind: 'union', members }, whenFalse: first.whenFalse };
}

/** `any` / `unknown` and unions that mix kinds are tagged boxes at run time: no LLVM `switch` on a pointer */
function isBoxed(type: Type<any> | undefined, context: TypeInferenceContext<any>, depth = 0): boolean
{
    if (type?.kind === 'typeRef' && depth < 4)
    {
        const resolved = resolveDeclared(context, type) ?? declareFromAnyModule(context as never, type.name ?? '');
        return !!resolved && resolved !== type && isBoxed(resolved, context, depth + 1);
    }
    // a `number` is a double: an LLVM `switch` needs an integer
    if (type?.kind === 'primitive')
        return type.name === 'any' || type.name === 'unknown' || type.name === 'number';
    // an enum with string members compares strings
    if (type?.kind === 'enum')
    {
        for (const value of (type as unknown as { members: Map<string, number | string> }).members.values() as unknown as (number | string)[])
            if (typeof value === 'string')
                return true;
        return false;
    }
    if (type?.kind === 'union')
    {
        for (const m of (type as { members: Type<any>[] }).members)
        {
            if (m.kind === 'class' || m.kind === 'typeRef' || (m.kind === 'primitive' && m.name === 'string'))
                return true;
            if (isBoxed(m, context, depth + 1))
                return true;
        }
        return false;
    }
    return false;
}

function isStringy(type: Type<any> | undefined, context: TypeInferenceContext<any>, depth = 0): boolean
{
    switch (type?.kind)
    {
        case 'primitive': return type.name === 'string';
        case 'class': return type.name === 'String';
        case 'literal': return isStringy(type.parent as Type<any>, context, depth);
        case 'union':
        {
            for (const m of (type as { members: Type<any>[] }).members)
                if (!(isStringy(m, context, depth) || (m.kind === 'primitive' && (m.name === 'undefined' || m.name === 'null'))))
                    return false;
            return true;
        }
        // `name: PrimitiveKind` with `type PrimitiveKind = 'a' | 'b'`: what the alias stands for
        case 'typeRef':
        {
            const resolved = depth < 4 ? resolveDeclared(context, type) ?? declareFromAnyModule(context as never, type.name ?? '') : undefined;
            return !!resolved && resolved !== type && isStringy(resolved, context, depth + 1);
        }
        default: return false;
    }
}
