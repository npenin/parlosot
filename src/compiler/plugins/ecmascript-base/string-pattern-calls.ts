import { BinaryExpression, CallExpression, ConstantExpression, ParameterExpression, TernaryExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import { TernaryOperator } from '../../../parser/expressions/ternary-operator.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { augmentResults } from '../../../pipeline/runner.js';
import type { PipelineRunResult } from '../../../pipeline/types.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../shared/extensions.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';

/**
 * `s.replace(re, x)` / `replaceAll` / `split` / `search` / `match` / `matchAll` on a string, with a regex: the RegExp runtime does the work, `re.replace(s, x)`.
 * Gives the result of the call written so; undefined when the call is no such one. `plainType` is the type of the receiver without `undefined`.
 */
export function inferStringPatternCall(expression: Located & CallExpression<any, any>, receiver: Located & ExpressionLite, receiverType: Type<any> | undefined, plainType: Type<any> | undefined,
    context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode> | undefined
{
    const method = expression.method.type === ExpressionType.ConstantExpression ? (expression.method as ConstantExpression<string>).value : undefined;
    if (typeof method !== 'string' || !['replace', 'replaceAll', 'split', 'search', 'match', 'matchAll'].includes(method) || expression.arguments.length < 1 || !isText(plainType))
        return undefined;
    const patternResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
    augmentResults(context, patternResult);
    const pattern = (patternResult.output ?? expression.arguments[0]) as Located & ExpressionLite;
    if (!isRegExp(patternResult.success ? widen(context.getType(pattern)) : undefined))
        return undefined;
    const loc = expression.loc;
    const rewritten = Object.assign(new CallExpression(pattern as never, Object.assign(new ConstantExpression(method === 'replaceAll' ? 'replace' : method), { loc }) as never,
        [receiver, ...(expression.arguments as unknown[]).slice(1)] as never, false), { loc });
    return inferRewritten(expression, rewritten, receiver, receiverType, context, walker);
}

/** infers `rewritten`, which has the receiver of `expression` as an argument: `x?.replace(re, y)` with `x` absent is `undefined`, so the test of `?.` is written out */
function inferRewritten(expression: Located & CallExpression<any, any>, rewritten: Located & CallExpression<any, any>, receiver: Located & ExpressionLite, receiverType: Type<any> | undefined,
    context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode>
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
    const receiverMayBeAbsent = receiverType?.kind === 'union' && receiverType.members.some(member => member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'));
    const absentPossible = expression.optional && receiverMayBeAbsent
        && (receiver.type === ExpressionType.ParameterExpression || receiver.type === ExpressionType.MemberExpression);
    const guarded = absentPossible
        ? at(new TernaryExpression(
            at(new BinaryExpression(receiver as never, '!=', at(new ParameterExpression('undefined')) as never)) as never,
            TernaryOperator.Question, rewritten as never, at(new ParameterExpression('undefined')) as never))
        : rewritten;
    const result = walker.inferType(guarded as unknown as LocatedASTNode, context, walker);
    augmentResults(context, result);
    return context.pass((result.output ?? guarded) as any) as any;
}

function isText(type: Type<any> | undefined): boolean
{
    return type !== undefined
        && (type.kind === 'primitive' && type.name === 'string' || type.kind === 'class' && type.name === 'String'
            || type.kind === 'literal' && type.parent.kind === 'primitive' && type.parent.name === 'string');
}

function isRegExp(type: Type<any> | undefined): boolean
{
    return type !== undefined
        && (type.kind === 'primitive' && type.name === 'regex' || type.kind === 'class' && type.name === 'RegExp'
            || type.kind === 'typeRef' && (type.name === 'RegExp' || type.base?.kind === 'class' && type.base.name === 'RegExp'));
}
