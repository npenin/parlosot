import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { NumberRuntimeMarker, numberRuntimeType } from './number-runtime.js';
import { anyIterationName, anyIterationType } from './any-iteration-type.js';
import { replacedIterationName, replacedIterationType } from './replaced-iteration-type.js';
import { stringReplacerName, stringReplacerType } from './string-replacer-type.js';
import { typedArraySourceName, typedArraySourceType } from './typed-array-argument.js';

/** Types the runtime class an earlier walk of the tree wrote as the receiver of a call (`NumberRuntime.toString(n)` for `n.toString()`): only that walk typed it */
export function typeRuntimeReceiver(receiver: ExpressionLite, context: { setType(node: ExpressionLite, type: Type<any>): void }): void
{
    const written = receiver as { value?: unknown; name?: unknown };
    if (written.value === NumberRuntimeMarker)
        context.setType(receiver, numberRuntimeType as Type<any>);
    else if (written.name === stringReplacerName)
        context.setType(receiver, stringReplacerType as Type<any>);
    else if (written.name === anyIterationName)
        context.setType(receiver, anyIterationType as Type<any>);
    else if (written.name === replacedIterationName)
        context.setType(receiver, replacedIterationType as Type<any>);
    else if (written.name === typedArraySourceName)
        context.setType(receiver, typedArraySourceType as Type<any>);
}
