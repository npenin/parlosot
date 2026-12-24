import { mapState, registerCompilationState } from '../../../../pipeline/compilation-state.js';
import { bindAliasParam, lookupTypeAliasParams, registerTypeAliasParams } from './_inheritance.js';
import { substituteTypeParams } from './_type-match.js';
import type { Type } from './_types.js';

/** the defaults of the type parameters of each alias (`type Result<T = Output> = ..`), by parameter name */
const aliasDefaults = new Map<string, Map<string, Type<any>>>();
registerCompilationState(mapState(aliasDefaults));

/** notes the type parameters `alias` is declared with; `bind` gives the names of a default their meaning in the module of the alias, which its users cannot see */
export function registerAliasParameters(alias: string, params: readonly { name?: string; default?: unknown }[], bind: (type: Type<any>) => Type<any>): void
{
    if (!params.length)
        return;
    registerTypeAliasParams(alias, params.map(param => param.name ?? ''));
    const written = params.filter(param => param.default).map((param): [string, Type<any>] => [param.name ?? '', bind(param.default as Type<any>)]);
    if (written.length)
        aliasDefaults.set(alias, new Map(written));
    else
        aliasDefaults.delete(alias);
}

/** What the alias `name`, which stands for `target`, stands for when it is applied to `typeArgs`: `Either<X, Y>` where `type Either<A, B> = A | B` is `X | Y`. A parameter left out is its default. */
export function applyAliasArguments<Kind>(name: string | undefined, target: Type<Kind>, typeArgs: Type<Kind>[] | undefined): Type<Kind>
{
    const params = name ? lookupTypeAliasParams(name) : undefined;
    const defaults = name ? aliasDefaults.get(name) : undefined;
    if (!params || !typeArgs?.length && !defaults)
        return target;
    const bindings = new Map<string, Type<Kind>>();
    params.forEach((param, index) =>
    {
        const argument = typeArgs?.[index] ?? defaults?.get(param) as Type<Kind> | undefined;
        if (argument)
            bindAliasParam(bindings, param, argument);
    });
    return substituteTypeParams(target, bindings);
}
