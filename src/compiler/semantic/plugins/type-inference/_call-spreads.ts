import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { ConstantExpression, MemberExpression, ParameterExpression, SpreadExpression, type CallExpression } from '../../../../parser/expressions/index.js';
import type { Located } from '../../../../shared/extensions.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { widen } from './_narrowing.js';
import type { Type } from './_types.js';

/** `f(...pair)` where `pair` is a variable of a tuple type: the length is known, so it is `f(pair[0], pair[1])` */
export function expandTupleSpreads(expression: Located & CallExpression<any, any>, context: TypeInferenceContext<any>): void
{
    const args = expression.arguments as unknown as { type?: string; source?: { type?: string; name?: string; loc?: Located['loc'] } }[];
    for (let index = args.length - 1; index >= 0; index--)
    {
        const spread = args[index]!;
        const name = spread.type === 'spread' && spread.source?.type === ExpressionType.ParameterExpression ? spread.source.name : undefined;
        const type = name ? widen(context.lookupVariable(name)?.type) : undefined;
        if (type?.kind !== 'tuple' || type.elements.some(element => element.rest))
            continue;
        const loc = spread.source!.loc ?? expression.loc;
        args.splice(index, 1, ...type.elements.map((_, position) => Object.assign(new MemberExpression(
            Object.assign(new ParameterExpression(name!), { loc }) as never,
            Object.assign(new ConstantExpression(position), { loc }) as never, false), { loc }) as never));
    }
}

/** a `new` or `super(..)` whose constructor takes `...rest`: the position and the type of that parameter, for the emitter to collect its arguments */
export type WithConstructorRest = { constructorRest?: { index: number; type: Type<any> } };

export function noteRestParameter(expression: object, parameters: readonly { type?: Type<any> | undefined; rest?: boolean | undefined }[]): void
{
    const index = parameters.findIndex(parameter => parameter.rest);
    const type = parameters[index]?.type;
    if (type)
        (expression as WithConstructorRest).constructorRest = { index, type };
}

/** the argument that hands `parameter` on to another function: its name, spread again when it is `...rest` */
export function forwardedArgument(parameter: { name: unknown; rest?: boolean | undefined }, loc: Located['loc']): unknown
{
    const read = Object.assign(new ParameterExpression(String(parameter.name)), { loc });
    return parameter.rest ? new SpreadExpression(read) : read;
}
