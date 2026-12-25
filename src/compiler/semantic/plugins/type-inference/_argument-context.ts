import type { FunctionType, Type } from './_types.js';

/** `(p) => ..` without the types of its parameters: it takes them from the parameter it is given for, so it is inferred after the other arguments */
export function awaitsParameterTypes(argument: unknown): boolean
{
    const candidate = argument as { type?: string; name?: unknown; parameters?: { declaredType?: unknown }[] };
    return candidate.type === 'function-declaration' && typeof candidate.name === 'string' && candidate.name.startsWith('anonymous<')
        && !!candidate.parameters?.some(parameter => !parameter.declaredType);
}

/** an object literal given for a parameter that says what `this` is in its members (`membersThis`, as `ThisType` in TypeScript): the literal is told */
export function tellMembersThis(args: readonly unknown[], signature: () => FunctionType<any> | undefined): void
{
    const isLiteral = (argument: unknown): boolean => (argument as { newType?: unknown }).newType === '{';
    if (!args.some(isLiteral))
        return;
    signature()?.parameters.forEach((parameter, i) =>
    {
        const membersThis = (parameter as { membersThis?: Type<any> }).membersThis;
        if (membersThis && args[i] && isLiteral(args[i]))
            (args[i] as { membersThis?: Type<any> }).membersThis = membersThis;
    });
}
