import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { ArrayClassType, anyType, nullType, numberType, stringType, undefinedType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { iterationCall } from './any-iteration-type.js';
import { isIterated } from './written-iteration.js';

const isAbsent = (type: Type<any>): boolean => type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);

const isText = (type: Type<any> | undefined): boolean =>
    type?.kind === 'primitive' && type.name === stringType.name || type?.kind === 'literal' && typeof type.value === 'string';

/** whether the value may be something else than an array: only then does the runtime look at it */
function mayBeNoArray(type: Type<any> | undefined): boolean
{
    switch (type?.kind)
    {
        case 'primitive':
            return !isAbsent(type);
        case 'literal':
        case 'function':
        case 'object':
            return true;
        case 'class':
            return type.native === false && type.name !== ArrayClassType.name;
        case 'union':
            return type.members.some(mayBeNoArray);
        default:
            return false;
    }
}

/** the element type of an array type, when it is a primitive: such an array holds no entries of a `Map` */
function holdsPrimitives(type: Type<any> | undefined): boolean
{
    const element = type?.kind === 'typeRef' ? type.typeArgs?.[0] : type?.kind === 'class' ? type.appliedTypeArgs?.[0] : undefined;
    return element?.kind === 'primitive' && element.name !== anyType.name;
}

/**
 * `new Set(x)` / `new Map(x)` where `x` may be no array: the constructors take one, so the runtime walks `x` into it (any-iteration.tsn).
 * `elementOf` tells the type of what an object with an iterator gives, when it is known. `undefined` when `x` is handed over as it is.
 */
export function iterableAsArray(argument: ExpressionLite, type: Type<any> | undefined, elementOf: () => Type<any> | undefined, collection: string, context: TypeInferenceContext<any>,
    infer: (node: ExpressionLite) => ExpressionLite): ExpressionLite | undefined
{
    const entries = collection === 'Map';
    if (!mayBeNoArray(type) && !(entries && holdsPrimitives(type)) && !(isJavaScriptModule(context) && isIterated(type, context)))
        return undefined;
    const call = infer(iterationCall(entries ? 'pairs' : 'list', argument, (argument as { loc?: unknown }).loc) as ExpressionLite);
    const element = entries || isText(type) ? undefined : elementOf();
    const given = entries ? { kind: 'tuple', elements: [{ type: anyType }, { type: anyType }] } as Type<any>
        : isText(type) ? stringType
            // (as a value it takes the form `any` has: only these are the same in an array of their own)
            : element?.kind === 'primitive' && [stringType.name, numberType.name].includes(element.name) ? element : anyType;
    context.setType(call, { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [given] } as Type<any>);
    return call;
}
