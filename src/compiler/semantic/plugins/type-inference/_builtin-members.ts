import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { isGlobalName, isJavaScriptModule } from './_javascript.js';
import { anyType, type Type } from './_types.js';

/** the marks resolve-import leaves on a member read from the name of a built-in (resolve-import/builtin-values.ts) */
interface MarkedMember
{
    builtinMember?: string;
    builtinPrototype?: string;
}

/**
 * Whether what a member read without a call gives is only known at run time: a call of a method every value has is typed by its result, but the
 * method read from an `any` as a value is a function that takes a receiver.
 */
export function isHeldMember(sourceType: Type<any>): boolean
{
    return sourceType.kind === 'primitive' && sourceType.name === anyType.name;
}

/**
 * The type of a method called with `given` arguments, `member` being the one it has whatever its receiver is: a value only known at run time may
 * bring a version that takes more (a number's `toString(16)`), which is then found and called at run time.
 */
export function calledMember(sourceType: Type<any>, given: number, member: Type<any> | undefined): Type<any> | undefined
{
    return isHeldMember(sourceType) && member?.kind === 'function' && given > member.parameters.length ? anyType : member;
}

/**
 * The type of `Object.keys` or `Object.prototype` read without a call, where the built-in's own value or its prototype object is what is
 * read; `undefined` when the expression is inferred like any other. A mark whose name is no built-in here is removed.
 */
export function builtinMemberType(expression: ExpressionLite, context: TypeInferenceContext<Type<any>>): Type<any> | undefined
{
    const marks = expression as MarkedMember;
    if (marks.builtinPrototype)
    {
        if (isGlobalName(context, marks.builtinPrototype))
            return anyType;
        delete marks.builtinPrototype;
    }
    if (!marks.builtinMember)
        return undefined;
    if (!isGlobalName(context, marks.builtinMember))
        delete marks.builtinMember;
    // (in `.js` the built-in's value is read, so what it gives is `any`; `.tsn` keeps the function the name stands for)
    else if (isJavaScriptModule(context))
        return anyType;
    return undefined;
}
