/** The type parameters a called function can name, with the constraints its signature declares. */
import type { TypeInferenceContext } from '../type-inference.js';
import { resolveNamedType } from './_later-declaration.js';
import type { FunctionType, Type } from './_types.js';

/** a type parameter as a signature declares it */
export type DeclaredParameter = { name: string; constraint?: Type<any> };

/** the type parameters that `callee`, a method of `receiver` when there is one, can name */
export function calleeTypeParams(callee: FunctionType<any>, receiver: unknown, context: TypeInferenceContext<any>): DeclaredParameter[]
{
    const owner = receiver ? resolveNamedType(context.getType(receiver as never) as Type<any> | undefined, context) : undefined;
    const ofClass = owner?.kind === 'class' ? owner.typeParams ?? [] : [];
    return [...ofClass, ...callee.typeParams ?? []] as DeclaredParameter[];
}
