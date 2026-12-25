import { CallExpression, ConstantExpression, MemberExpression, NewExpression, ParameterExpression, TernaryExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { TernaryOperator } from '../../../parser/expressions/ternary-operator.js';
import { AsExpression } from '../../../parser/plugins/as-operator-plugin.js';
import { augmentResults } from '../../../pipeline/runner.js';
import type { PipelineRunResult } from '../../../pipeline/types.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../shared/extensions.js';
import { isRuntimeSource } from '../../../shared/source-root.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { typesEqual } from '../../semantic/plugins/type-inference/_type-match.js';
import { anyType, arrayElementOf, type Type } from '../../semantic/plugins/type-inference/_types.js';

type IsArray = (type: Type<any>) => boolean;

/**
 * `xs.concat(..)` on an array, with an argument that is no array or may be none: `concat` appends it. The method of the array class takes arrays only, so
 * in `.tsn` such an argument is made one (`[x]`), at run time where only that tells. In JavaScript the result may hold anything: the call is one on an `any`,
 * and its result is given back (undefined: the call goes on as it is).
 */
export function inferArrayConcat(expression: Located & CallExpression<any, any>, receiver: Located & ExpressionLite, receiverType: Type<any>, isArray: IsArray,
    context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode> | undefined
{
    if (expression.method.type !== ExpressionType.ConstantExpression || (expression.method as ConstantExpression<string>).value !== 'concat' || !isArray(receiverType)
        || isRuntimeSource((context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName ?? ''))
        return undefined;
    const element = arrayElementOf(receiverType);
    const inJavaScript = isJavaScriptModule(context);
    const written = expression.arguments as unknown as (Located & ExpressionLite)[];
    const isSpread = (argument: unknown) => (argument as { type?: string }).type === 'spread';
    for (let i = 0; i < written.length; i++)
    {
        if (isSpread(written[i]) || !inJavaScript && (written[i] as { newType?: string }).newType === '[')
            continue;
        const result = walker.inferType(written[i] as ASTNode as LocatedASTNode, context, walker);
        augmentResults(context, result);
        if (result.output)
            written[i] = result.output as Located & ExpressionLite;
        const type = result.success ? widen(context.getType(written[i]!)) as Type<any> | undefined : undefined;
        if (!type || !element)
            continue;
        if (inJavaScript)
        {
            const given = isArray(type) ? arrayElementOf(type) : undefined;
            if ((!given || !typesEqual(given, element)) && !written.some(isSpread))
                return inferOnAny(expression, receiver, context, walker);
        }
        else if (isNoArray(type, isArray) || !isArray(type) && typesEqual(type, element) && !isDynamic(type))
            written[i] = listOf(written[i]!, expression.loc) as Located & ExpressionLite;
        else if (mayBeNoArray(type, isArray))
            written[i] = Object.assign(new CallExpression(undefined as never, listCallback(element, expression.loc) as never, [written[i]!] as never, false), { loc: expression.loc });
    }
    return undefined;
}

/** `(($a: any, $0: any) => $a.concat($0))(xs, x)`: the parameters turn each value into an `any` (a cast would only name it one) */
function inferOnAny(expression: Located & CallExpression<any, any>, receiver: Located & ExpressionLite, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>)
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
    const names = (expression.arguments as unknown[]).map((_, i) => '$' + i);
    const call = at(new CallExpression(at(new ParameterExpression('$a')) as never, expression.method as never, names.map(name => at(new ParameterExpression(name))) as never, !!expression.optional));
    const rewritten = at(new CallExpression(undefined as never, lambda(['$a', ...names], anyType, call, expression.loc) as never, [receiver, ...(expression.arguments as unknown[])] as never, false));
    const result = walker.inferType(rewritten as unknown as LocatedASTNode, context, walker);
    augmentResults(context, result);
    return context.pass((result.output ?? rewritten) as any) as any;
}

function isDynamic(type: Type<any>): boolean
{
    return type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
}

function isNoArray(type: Type<any>, isArray: IsArray): boolean
{
    if (type.kind === 'union')
        return type.members.every(member => isNoArray(member as Type<any>, isArray));
    return !isArray(type) && !isDynamic(type) && ['primitive', 'literal', 'object', 'function', 'native', 'class'].includes(type.kind);
}

function mayBeNoArray(type: Type<any>, isArray: IsArray): boolean
{
    return isDynamic(type) || type.kind === 'union' && type.members.some(member => isDynamic(member as Type<any>) || isNoArray(member as Type<any>, isArray));
}

/** `[value]` */
function listOf(value: ExpressionLite, loc: unknown): ExpressionLite
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    return at(Object.assign(new NewExpression(at(new MemberExpression(value as never, at(new ConstantExpression(0)) as never, false)) as never), { newType: '[' })) as never;
}

/** a function of the parameters `names`, all of the type `parameterType`, that gives `result` */
function lambda(names: string[], parameterType: Type<any> | undefined, result: unknown, loc: unknown): unknown
{
    return {
        type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
        parameters: names.map(name => ({ name, type: 'parameter-declaration', declaredType: parameterType, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc })),
        body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: result }] },
        exported: false, generic: undefined, loc,
    };
}

/** `Array.isArray($v) ? whenList : whenValue` */
function byKind(whenList: ExpressionLite, whenValue: ExpressionLite, loc: unknown): ExpressionLite
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    return at(new TernaryExpression(
        at(new CallExpression(at(new ParameterExpression('Array')) as never, at(new ConstantExpression('isArray')) as never, [at(new ParameterExpression('$v'))] as never, false)) as ExpressionLite,
        TernaryOperator.Question, whenList as never, whenValue as never));
}

/** `(v: any) => Array.isArray(v) ? v as T[] : [v as T]` */
function listCallback(element: Type<any>, loc: unknown): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const value = () => at(new ParameterExpression('$v')) as ExpressionLite;
    const list = { kind: 'typeRef', name: 'Array', typeArgs: [element] } as Type<any>;
    return lambda(['$v'], anyType, byKind(at(new AsExpression(value(), list)) as ExpressionLite, listOf(at(new AsExpression(value(), element)) as ExpressionLite, loc), loc), loc);
}

/** what `flat` maps each element with: the element itself when it is an array, else an array of it */
export function flattenCallback(element: Type<any> | undefined, isArray: IsArray, loc: unknown): unknown
{
    const members = element?.kind === 'union' ? element.members : element ? [element] : [];
    const arrays = members.filter(member => isArray(member as Type<any>)).length;
    const value = () => Object.assign(new ParameterExpression('$v'), { loc }) as ExpressionLite;
    // (an element that may or may not be an array is told at run time)
    const unknown = !element || isDynamic(element);
    return lambda(['$v'], undefined, arrays && arrays === members.length ? value() : !arrays && !unknown ? listOf(value(), loc) : byKind(value(), listOf(value(), loc), loc), loc);
}
