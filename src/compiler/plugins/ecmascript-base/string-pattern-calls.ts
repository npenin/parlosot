import { BinaryExpression, CallExpression, ConstantExpression, ParameterExpression, TernaryExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import { TernaryOperator } from '../../../parser/expressions/ternary-operator.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { augmentResults } from '../../../pipeline/runner.js';
import type { PipelineRunResult } from '../../../pipeline/types.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../shared/extensions.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { expandFunctionAlias } from '../../semantic/plugins/type-inference/call.js';
import { anyType, stringType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { isRuntimeSource } from '../../../shared/source-root.js';
import { stringReplacerName, stringReplacerType } from './string-replacer-type.js';
import { moveWrittenCall } from './written-calls.js';

/**
 * `s.replace(re, x)` / `replaceAll` / `split` / `search` / `match` / `matchAll` on a string, with a regex: the RegExp runtime does the work, `re.replace(s, x)`.
 * `replace` and `replaceAll` with what may be a function are `StringReplacer.replace(s, p, f)`, also when the receiver is only known at run time.
 * Gives the result of the call written so; undefined when the call is no such one. `plainType` is the type of the receiver without `undefined`.
 */
export function inferStringPatternCall(expression: Located & CallExpression<any, any>, receiver: Located & ExpressionLite, receiverType: Type<any> | undefined, plainType: Type<any> | undefined,
    context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode> | undefined
{
    const method = expression.method.type === ExpressionType.ConstantExpression ? (expression.method as ConstantExpression<string>).value : undefined;
    if (typeof method !== 'string' || !['replace', 'replaceAll', 'split', 'search', 'match', 'matchAll'].includes(method) || expression.arguments.length < 1
        || !isText(plainType) && !isDynamic(plainType))
        return undefined;
    if ((method === 'replace' || method === 'replaceAll') && expression.arguments.length === 2 && mayBeFunction(expression, context, walker))
        return inferReplacerCall(expression, method, receiver, receiverType, isDynamic(plainType), context, walker);
    if (!isText(plainType))
        return undefined;
    const patternResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
    augmentResults(context, patternResult);
    const pattern = (patternResult.output ?? expression.arguments[0]) as Located & ExpressionLite;
    if (!isRegExp(patternResult.success ? widen(context.getType(pattern)) : undefined))
        return undefined;
    const loc = expression.loc;
    const rewritten = Object.assign(new CallExpression(pattern as never, Object.assign(new ConstantExpression(method === 'replaceAll' ? 'replace' : method), { loc }) as never,
        [receiver, ...(expression.arguments as unknown[]).slice(1)] as never, false), { loc });
    moveWrittenCall(expression, rewritten, 'pattern');
    return inferRewritten(expression, rewritten, receiver, mayBeAbsent(receiverType), context, walker);
}

/** whether the replacement (the second argument) is a function or something only known at run time; it is inferred to tell, unless it is written in place */
function mayBeFunction(expression: Located & CallExpression<any, any>, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): boolean
{
    // (the runtime's own calls are the ones a rewritten call ends in)
    if (isRuntimeSource((context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName ?? ''))
        return false;
    const replacement = expression.arguments[1] as ExpressionLite;
    if ((replacement as { type?: string }).type === 'function-declaration')
        return true;
    if (replacement.type === ExpressionType.ConstantExpression || (replacement as { type?: string }).type === 'spread')
        return false;
    const result = walker.inferType(replacement as ASTNode as LocatedASTNode, context, walker);
    augmentResults(context, result);
    if (result.output)
        (expression.arguments as unknown[])[1] = result.output;
    return result.success && isFunctionLike(context.getType(expression.arguments[1] as ExpressionLite), context);
}

function isFunctionLike(written: Type<any> | undefined, context: TypeInferenceContext<any>): boolean
{
    const type = widen(written);
    if (!type)
        return false;
    if (type.kind === 'union')
        return type.members.some(member => isFunctionLike(member, context));
    return type.kind === 'function' || isDynamic(type) || type.kind === 'typeRef' && !!type.name && !type.base && expandFunctionAlias(context, type) !== undefined;
}

/** `s.replace(p, f)`: `StringReplacer.replace(s, p, f)`. `dynamic`: the receiver may be anything */
function inferReplacerCall(expression: Located & CallExpression<any, any>, method: string, receiver: Located & ExpressionLite, receiverType: Type<any> | undefined, dynamic: boolean,
    context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode>
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
    annotateReplacer(expression.arguments[1]);
    const source = at(new ParameterExpression(stringReplacerName)) as Located & ExpressionLite;
    context.setType(source, stringReplacerType as Type<any>);
    // (`f()?.replace(..)`: a receiver that cannot be written twice is tested by the runtime)
    const testedThere = dynamic || !!expression.optional && mayBeAbsent(receiverType) && !canBeRepeated(receiver);
    const args: unknown[] = [receiver, expression.arguments[0], expression.arguments[1]];
    if (testedThere)
        args.push(at(new ParameterExpression(expression.optional ? 'true' : 'false')));
    const rewritten = at(new CallExpression(source as never, at(new ConstantExpression(testedThere ? method + 'Of' : method)) as never, args as never, false)) as Located & CallExpression<any, any>;
    // (no import brings the class in: its module is compiled when this call is emitted)
    Object.assign(rewritten, { unimported: true });
    if (!testedThere)
        moveWrittenCall(expression, rewritten, 'listed');
    return inferRewritten(expression, rewritten, receiver, !testedThere && mayBeAbsent(receiverType), context, walker);
}

/** a replacer written in place gets the types JavaScript gives its arguments: the match is text, the others are groups, a position, the whole text */
function annotateReplacer(replacer: unknown): void
{
    const written = replacer as { type?: string; parameters?: { declaredType?: Type<any>; initializer?: unknown; rest?: boolean }[] };
    if (written.type !== 'function-declaration' || !written.parameters)
        return;
    written.parameters.forEach((parameter, index) =>
    {
        if (!parameter.declaredType && !parameter.initializer)
            parameter.declaredType = parameter.rest ? { kind: 'typeRef', name: 'Array', typeArgs: [anyType] } as Type<any> : index === 0 ? stringType : anyType;
    });
}

/** infers `rewritten`, which has the receiver of `expression` as an argument: `x?.replace(re, y)` with `x` absent is `undefined`, so the test of `?.` is written out */
function inferRewritten(expression: Located & CallExpression<any, any>, rewritten: Located & CallExpression<any, any>, receiver: Located & ExpressionLite, receiverMayBeAbsent: boolean,
    context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode>
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
    const guarded = expression.optional && receiverMayBeAbsent && canBeRepeated(receiver)
        ? at(new TernaryExpression(
            at(new BinaryExpression(receiver as never, '!=', at(new ParameterExpression('undefined')) as never)) as never,
            TernaryOperator.Question, rewritten as never, at(new ParameterExpression('undefined')) as never))
        : rewritten;
    const result = walker.inferType(guarded as unknown as LocatedASTNode, context, walker);
    augmentResults(context, result);
    return context.pass((result.output ?? guarded) as any) as any;
}

function mayBeAbsent(type: Type<any> | undefined): boolean
{
    return type?.kind === 'union' && type.members.some(member => member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'));
}

/** a name or a member of one: evaluated twice, it gives the same value and does nothing else */
function canBeRepeated(receiver: ExpressionLite): boolean
{
    return receiver.type === ExpressionType.ParameterExpression || receiver.type === ExpressionType.MemberExpression;
}

function isDynamic(type: Type<any> | undefined): boolean
{
    return type?.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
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
