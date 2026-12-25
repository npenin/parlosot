import { anyType, ArrayClassType, type Type } from './_types.js';

/**
 * The type of a parameter nothing gives a type to: any value, and for `...rest` the array of them. `unwritten` tells a function known to take
 * that array from a value of the type "any function", `(...args: any[]) => any`, which says nothing about what it takes.
 */
export function unwrittenType(parameter: unknown): Type<any>
{
    if (!(parameter as { rest?: boolean }).rest)
        return anyType;
    return { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [anyType], unwritten: true } as Type<any>;
}

export function writeUnwrittenTypes(parameters: readonly unknown[] | undefined): void
{
    for (const parameter of parameters ?? [])
        (parameter as { declaredType?: Type<any> }).declaredType ??= unwrittenType(parameter);
}
