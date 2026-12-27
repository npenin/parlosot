import { CallExpression, ParameterExpression } from '../../../parser/expressions/index.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { Located } from '../../../shared/extensions.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { anonymousFunction } from '../../semantic/plugins/type-inference/_anonymous-function.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import { writtenCallOf } from '../../semantic/plugins/type-inference/_written-call.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { compilerCall, isRepeatable, keepWrittenArguments, type InferNode } from './written-calls.js';

/** the argument of a call as a function that runs for each element reads it */
export interface HeldArgument
{
    value: ExpressionLite;
    /** what the call is given, for that function: the function itself, or one that is given the argument and returns it */
    callback(run: Record<string, unknown>, parameterTypes: (Type<any> | undefined)[]): unknown;
}

/**
 * The argument of `xs.indexOf(f())`, about to be written into a function that runs for each element. A constant or a name is read there; anything else is evaluated
 * once, where the call has its arguments (not at all in `xs?.indexOf(f())` without `xs`): `xs.findIndex(($0 => $v => $v === $0)(f()))`.
 */
export function holdArgument(expression: Located & CallExpression<any, any>, infer: InferNode, context: TypeInferenceContext<any>): HeldArgument
{
    const loc = expression.loc;
    const written = expression.arguments[0] as unknown as ExpressionLite;
    const inPlace: HeldArgument = { value: written, callback: run => run };
    if (isRepeatable(written))
    {
        keepWrittenArguments(expression, infer);
        return inPlace;
    }
    const argument = infer(written);
    const type = context.getType(argument) as Type<any> | undefined;
    if (!type)
        return inPlace;
    return {
        value: Object.assign(new ParameterExpression('$0'), { loc }) as unknown as ExpressionLite,
        callback: (run, parameterTypes) =>
        {
            (run['parameters'] as { declaredType?: Type<any> | undefined }[]).forEach((parameter, i) => { parameter.declaredType ??= parameterTypes[i]; });
            const given = compilerCall(Object.assign(new CallExpression(undefined as never, anonymousFunction(['$0'], widen(type), run, loc) as never, [argument] as never, false), { loc }));
            // (for the ownership checks: what the function it returns does with the elements)
            Object.assign(given, { rewrittenFrom: run['rewrittenFrom'] });
            const noted = writtenCallOf(expression);
            if (noted)
            {
                noted.order = 'held';
                noted.holder = given;
            }
            return given;
        },
    };
}
