import { BinaryExpression, CallExpression, ConstantExpression, MemberExpression, ParameterExpression, TernaryExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { TernaryOperator } from '../../../parser/expressions/ternary-operator.js';
import type { Located } from '../../../shared/extensions.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { typesEqual } from '../../semantic/plugins/type-inference/_type-match.js';
import { arrayElementOf, booleanType, numberType, stringType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { flattenCallback } from './array-concat-calls.js';
import { holdArgument } from './held-argument.js';
import { compilerCall, forgetWrittenCall, isRepeatable, isWrittenCall, keepWrittenArguments, moveWrittenCall, type InferNode } from './written-calls.js';

/**
 * The methods of an array that are written with another one (`xs.indexOf(v)` is `xs.findIndex(x => x === v)`): changes `expression` in place, before its method
 * is inferred. Gives the receiver the call has from then on, or why the call cannot be compiled.
 */
export function rewriteArrayCall(expression: Located & CallExpression<any, any>, receiver: (Located & ExpressionLite) | undefined, isArrayLike: (type: Type<any>) => boolean,
    context: TypeInferenceContext<any>, infer: InferNode): { receiver: (Located & ExpressionLite) | undefined } | { refused: string }
{
    let previous = receiver;
    // an array as text is its elements joined with commas. A tuple (`[3, 4]` written in place, or inside an unannotated
    // array) is stored another way, which `join` cannot read: say so rather than print what is not there
    const joined = (expression.method as { value?: unknown }).value;
    if (previous && expression.method.type === ExpressionType.ConstantExpression && (joined === 'join' || joined === 'toString'))
    {
        let receiver = oneOf(widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>);
        let element = isArrayLike(receiver) ? arrayElementOf(receiver) : undefined;
        // `const a = [[1,2],[3,4]]`: the type of every entry listed once each, which is one type
        if (element && oneOf(element) !== element)
        {
            element = oneOf(element);
            receiver = { kind: 'typeRef', name: 'Array', typeArgs: [element] } as Type<any>;
        }
        if (isArrayLike(receiver))
        {
            context.setType(previous as ExpressionLite, receiver);
            // a literal written in place is read here, not by the `any` parameter around it: it holds plain elements
            delete (previous as { boxedElements?: boolean }).boxedElements;
        }
        if (receiver.kind === 'tuple' || element?.kind === 'tuple')
            return { refused: 'cannot turn a tuple into text: give the array a type, as in `const a: number[][] = ..`' };
        if (joined === 'toString' && expression.arguments.length === 0 && isArrayLike(receiver))
        {
            keepWrittenArguments(expression, infer);
            (expression as { method: unknown }).method = Object.assign(new ConstantExpression('join'), { loc: expression.loc });
        }
    }
    // `xs.indexOf(x)` / `xs.includes(x)` -> `xs.findIndex(v => v === x)` / `xs.some(v => v === x)`
    // `xs.join(sep)` -> `xs.reduce((a, v, i) => (i === 0 ? "" : a + sep) + v, "")`
    if (previous && expression.method.type === ExpressionType.ConstantExpression && expression.arguments.length <= 1
        && (expression.method as ConstantExpression<string>).value === 'join')
    {
        let arrayish = widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>;
        // `xs?.join(sep)`: the array of `T[] | undefined`
        if (arrayish.kind === 'union')
        {
            const present = arrayish.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
            if (present.length === 1)
                arrayish = present[0] as Type<any>;
        }
        const isArray = isArrayLike(arrayish);
        if (isArray)
        {
            const loc = expression.loc;
            const at = <T extends object>(node: T): T => Object.assign(node, { loc });
            const held = expression.arguments.length ? holdArgument(expression, infer, context) : undefined;
            if (!held)
                keepWrittenArguments(expression, infer);
            const separator = held?.value ?? at(new ConstantExpression(','));
            const parameter = (name: string) => ({ name, type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc });
            // (as in a template, not as in a sum: an element is turned into text)
            const concat = (left: unknown, right: unknown) => Object.assign(at(new BinaryExpression(left as ExpressionLite, '+', right as ExpressionLite)), { isTemplate: true });
            // an array element is joined itself (`[[1, 2], [3]]` reads "1,2,3")
            const element = arrayElementOf(arrayish);
            const text = () => element && isArrayLike(element)
                ? Object.assign(at(new CallExpression(at(new ParameterExpression('$v')) as never, at(new ConstantExpression('toString')) as never, [] as never, false)), { textOfValue: true })
                : at(new ParameterExpression('$v'));
            // `(i === 0 ? "" : a + sep) + v` (a bare `v` branch would return the element unconverted)
            const pick = concat(at(new TernaryExpression(
                at(new BinaryExpression(at(new ParameterExpression('$i')) as ExpressionLite, '===', at(new ConstantExpression(0)) as ExpressionLite)) as ExpressionLite,
                TernaryOperator.Question,
                at(new ConstantExpression('')) as ExpressionLite,
                concat(at(new ParameterExpression('$a')), separator),
            )), text());
            const lambda = {
                type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
                parameters: [parameter('$a'), parameter('$v'), parameter('$i')],
                body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: pick }] },
                exported: false, generic: undefined, loc,
            };
            (expression as { method: unknown }).method = Object.assign(Object.create(Object.getPrototypeOf(expression.method)), expression.method, { value: 'reduce' });
            (expression as { arguments: unknown[] }).arguments = [held ? held.callback(lambda, [stringType as Type<any>, element, numberType as Type<any>]) : lambda, at(new ConstantExpression(''))];
        }
    }
    if (previous && expression.method.type === ExpressionType.ConstantExpression && expression.arguments.length === 1)
    {
        const name = (expression.method as ConstantExpression<string>).value;
        let arrayish = widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>;
        // `xs?.includes(v)` on `T[] | undefined`: the method of the array (the absence is tested before the call)
        let mayBeAbsent = false;
        if (arrayish.kind === 'union')
        {
            const presentMembers = arrayish.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
            if (presentMembers.length === 1)
            {
                // `a?.b.find(f)`: the `?.` earlier in the chain means there may be no array at all
                mayBeAbsent = presentMembers.length < arrayish.members.length;
                arrayish = widen(presentMembers[0]!) as Type<any>;
            }
        }
        const isArray = isArrayLike(arrayish);
        // `xs.find(f)` -> `((a) => { const i = a.findIndex(f); return i < 0 ? undefined : a[i]; })(xs)`: the receiver and `f` run once, and the
        // miss is typed `undefined` at the call site, which knows how its element type spells it (a slot cannot: a `0` and a miss look alike)
        if (isArray && name === 'find')
        {
            const loc = expression.loc;
            const at = <T extends object>(node: T): T => Object.assign(node, { loc });
            const identifier = (id: string) => at(new ParameterExpression(id)) as ExpressionLite;
            // `xs?.find(f)`: no array, no index (`$a?.findIndex(f) ?? -1`), so the miss branch is taken
            // (a `?.` anywhere in the receiver (`a?.b.items.find(f)`) short-circuits this call too)
            const isOptional = mayBeAbsent || !!expression.optional || hasOptionalLink(previous);
            // (the callback is a parameter too where the backend may need it: `xs.find(f)` when the program replaced `find`)
            const callback = expression.arguments[0]! as ExpressionLite;
            // (one that is evaluated for an absent array too: a function written in place or a name)
            const listed = isWrittenCall(expression) && (!isOptional || (callback as { type?: string }).type === 'function-declaration' || isRepeatable(callback));
            if (!listed)
                forgetWrittenCall(expression);
            const search = compilerCall(at(new CallExpression(identifier('$a') as any, at(new ConstantExpression('findIndex')) as any, [(listed ? identifier('$f') : callback) as never], isOptional)));
            const index = isOptional
                ? at(new TernaryExpression(search as ExpressionLite, TernaryOperator.Question, search as ExpressionLite, at(new ConstantExpression(-1)) as ExpressionLite))
                : search;
            const lambda = {
                type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
                parameters: (listed ? [['$a', arrayish], ['$f', searchCallback(arrayElementOf(arrayish))]] as const : [['$a', arrayish]] as const)
                    .map(([name, declaredType]) => ({ name, type: 'parameter-declaration', declaredType, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc })),
                body: {
                    statementKind: 'block', loc, statements: [
                        { statementKind: 'variable-declaration', name: '$i', mutable: false, optional: false, exported: false, declaredType: undefined, initializer: index, loc },
                        {
                            statementKind: 'return', loc, value: at(new TernaryExpression(
                                at(new BinaryExpression(identifier('$i'), '<', at(new ConstantExpression(0)) as ExpressionLite)) as ExpressionLite,
                                TernaryOperator.Question,
                                identifier('undefined'),
                                at(new MemberExpression(identifier('$a') as any, identifier('$i') as any, false)) as ExpressionLite,
                            )),
                        },
                    ],
                },
                exported: false, generic: undefined, loc,
            };
            // (for the ownership checks: the call they see is still `xs.find(f)`)
            Object.assign(lambda, { rewrittenFrom: 'find' });
            (expression as { source: unknown }).source = undefined;
            (expression as { method: unknown }).method = lambda;
            (expression as { arguments: unknown[] }).arguments = listed ? [previous, callback] : [previous];
            if (listed)
                moveWrittenCall(expression, expression, 'listed');
            previous = undefined;
        }
        if (isArray && (name === 'indexOf' || name === 'includes'))
        {
            const loc = expression.loc;
            const held = holdArgument(expression, infer, context);
            const lambda = {
                type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
                parameters: [{ name: '$v', type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc }],
                body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: { type: 'binary', operator: '===', left: new ParameterExpression('$v'), right: held.value, loc } }] },
                exported: false, generic: undefined, loc,
                // (only compares: the ownership checks let it see what is searched for)
                rewrittenFrom: name,
            };
            (expression as { method: unknown }).method = Object.assign(Object.create(Object.getPrototypeOf(expression.method)), expression.method, { value: name === 'indexOf' ? 'findIndex' : 'some' });
            (expression as { arguments: unknown[] }).arguments = [held.callback(lambda, [arrayElementOf(arrayish)])];
        }
    }
    // `xs.flat()` -> `xs.flatMap(v => v)`, an element that is no array being wrapped in one
    if (previous && expression.method.type === ExpressionType.ConstantExpression && expression.arguments.length === 0
        && (expression.method as ConstantExpression<string>).value === 'flat')
    {
        const array = widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>;
        if (isArrayLike(array))
        {
            keepWrittenArguments(expression, infer);
            (expression as { method: unknown }).method = Object.assign(Object.create(Object.getPrototypeOf(expression.method)), expression.method, { value: 'flatMap' });
            (expression as { arguments: unknown[] }).arguments = [flattenCallback(arrayElementOf(array), isArrayLike, expression.loc)];
        }
    }
    return { receiver: previous };
}

/** a union listing the same type several times is that type */
function oneOf(type: Type<any>): Type<any>
{
    return type.kind === 'union' && type.members.length && type.members.every(member => typesEqual(member, type.members[0]!)) ? type.members[0]! : type;
}

/** a `?.` in what the call is reached through (`a?.b.items`) */
function hasOptionalLink(receiver: ExpressionLite | undefined): boolean
{
    let link = receiver as unknown as { optional?: boolean; source?: unknown } | undefined;
    for (let depth = 0; link && depth < 12; depth++)
    {
        if (link.optional)
            return true;
        link = link.source as typeof link;
    }
    return false;
}

function searchCallback(element: Type<any> | undefined): Type<any>
{
    const parameter = (name: string, type: Type<any>) => ({ name, type, optional: false, rest: false });
    return { kind: 'function', parameters: [parameter('value', element ?? unknownType as Type<any>), parameter('index', numberType as Type<any>)], returnType: booleanType } as Type<any>;
}
