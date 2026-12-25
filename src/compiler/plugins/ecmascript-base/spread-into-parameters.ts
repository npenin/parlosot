import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { heldReference } from '../../../parser/expressions/held-reference-expression.js';
import { CallExpression, ConstantExpression, MemberExpression, NewExpression, SpreadExpression } from '../../../parser/expressions/index.js';
import type { Located, LocatedASTNode } from '../../../shared/extensions.js';
import { iterationCall } from './any-iteration-type.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { isGlobalName, isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { resolveTypeReference } from '../../semantic/plugins/type-inference/_implicit-casts.js';

type Parameters = readonly { rest?: boolean | undefined }[];

/** whether the method is one the program declares: only then do its parameters say what a missing argument means */
function isOwnReceiver(source: ExpressionLite, context: TypeInferenceContext<any>): boolean
{
    const name = (source as { name?: unknown }).name;
    if (typeof name === 'string' && isGlobalName(context, name))
        return name === 'this' || name === 'super';
    const type = resolveTypeReference(context.getType(source), context);
    return type?.kind === 'object' || type?.kind === 'class' && !(type as { native?: unknown }).native;
}

/**
 * In plain JavaScript, `k(0, ...xs)` where the spread reaches parameters that are no rest: how many arguments there are is known at run time
 * only. The arguments are put in one list, evaluated once, and the parameters read it: `k(list[0], list[1])`, `undefined` past its end; a rest
 * parameter takes the others, `...list.slice(n)`. Changes the arguments of `call` and gives the expression, inferred, that stands for `whole`
 * (the call, or the `new` around it); `undefined` when there is nothing to do.
 */
export function spreadIntoParameters(whole: Located & ExpressionLite, call: CallExpression<any, any>, parametersOf: () => Parameters | undefined, context: TypeInferenceContext<any>, infer: (node: LocatedASTNode) => unknown): (Located & ExpressionLite) | undefined
{
    const first = call.arguments.findIndex(argument => (argument as { type?: string }).type === 'spread');
    if (first < 0 || !isJavaScriptModule(context))
        return undefined;
    // (asked for only here: looking up what a call calls may report an error)
    const parameters = parametersOf();
    if (!parameters)
        return undefined;
    const rest = parameters.findIndex(parameter => parameter.rest);
    if (rest >= 0 && first >= rest)
        return undefined;
    const source = call.source as ExpressionLite | undefined;
    const callee = (call.method as { name?: unknown }).name;
    if (source ? !isOwnReceiver(source, context) : typeof callee === 'string' && callee !== 'super' && isGlobalName(context, callee))
        return undefined;

    const at = <T extends object>(node: T): T => Object.assign(node, { loc: whole.loc });
    const member = (object: unknown, key: unknown): MemberExpression<any, any, any> => at(new MemberExpression(object as never, at(new ConstantExpression(key as never)) as never, false));
    const items = at(new NewExpression<any>(...call.arguments.map((argument, index) => member(argument, index))));
    items.newType = '[';
    const list = iterationCall('elements', items, whole.loc);
    const fixed = rest >= 0 ? rest : parameters.length;
    const passed: unknown[] = [];
    for (let index = 0; index < fixed; index++)
        passed.push(member(list, index));
    if (rest >= 0)
        passed.push(new SpreadExpression(at(new CallExpression(list as never, at(new ConstantExpression('slice')) as never, [at(new ConstantExpression(rest))] as never, false))));
    (call as { arguments: unknown }).arguments = passed;
    const held = heldReference(member(list, 0), whole);
    // JavaScript reads the receiver before the arguments
    const result = source && source.type !== ExpressionType.ParameterExpression ? heldReference(member(source, 'length'), held) : held;
    infer(result as unknown as LocatedASTNode);
    return result;
}
