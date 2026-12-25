import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { ConstantExpression, MemberExpression, ParameterExpression, type CallExpression } from '../../../../parser/expressions/index.js';
import type { Located } from '../../../../shared/extensions.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { widen } from './_narrowing.js';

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
