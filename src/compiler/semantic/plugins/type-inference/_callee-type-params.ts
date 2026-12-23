/** Gives the type parameters of a called function names that nothing in the program has, where a type of its signature leaves it. */
import type { TypeInferenceContext } from '../type-inference.js';
import { resolveTypeReference } from './_implicit-casts.js';
import { lookupObjectConstraint } from './_inheritance.js';
import { substituteTypeParams } from './_type-match.js';
import type { FunctionType, Type } from './_types.js';

/** a type parameter as a signature declares it */
export type DeclaredParameter = { name: string; constraint?: Type<any> };

/** the type parameters that `callee`, a method of `receiver` when there is one, can name */
export function calleeTypeParams(callee: FunctionType<any>, receiver: unknown, context: TypeInferenceContext<any>): DeclaredParameter[]
{
    const owner = receiver ? resolveTypeReference(context.getType(receiver as never) as Type<any> | undefined, context) : undefined;
    const ofClass = owner?.kind === 'class' ? owner.typeParams ?? [] : [];
    return [...ofClass, ...callee.typeParams ?? []] as DeclaredParameter[];
}

/** `type` with its own names for `typeParams`: the `U` of `map<U>` is not the `interface U` of the program that calls it */
export function withOwnNames(type: Type<any> | undefined, typeParams: DeclaredParameter[]): { type: Type<any> | undefined; typeParams: DeclaredParameter[] }
{
    if (!type || !typeParams.length)
        return { type, typeParams };
    const own = typeParams.map(({ name, constraint }) => ({ name: `${name} of the callee`, constraint: (lookupObjectConstraint(name) as Type<any> | undefined) ?? constraint }));
    const names = new Map(own.map((parameter, index): [string, Type<any>] => [typeParams[index]!.name, { kind: 'typeParam', name: parameter.name } as Type<any>]));
    return { type: substituteTypeParams(type, names), typeParams: own as DeclaredParameter[] };
}
