import { anyType, type ConditionalType, type Type, type TypeParam } from './_types.js';

/** What can be used where, when one of the two types is not decided yet: a type parameter, or a conditional type over one. */

type Assignable<Kind> = (source: Type<Kind>, target: Type<Kind>) => boolean;

/** what `parameter` is bound to; a parameter bound to itself is not */
function bindingOf<Kind>(parameter: TypeParam<Kind>, bindings: Map<string, Type<Kind>>): Type<Kind> | undefined
{
    const binding = bindings.get(parameter.name);
    return binding?.kind === 'typeParam' && binding.name === parameter.name ? undefined : binding;
}

/** whether `source` can be used as `target`, one of them at least a type parameter */
export function isParameterAssignable<Kind>(source: Type<Kind>, target: Type<Kind>, bindings: Map<string, Type<Kind>>, assignable: Assignable<Kind>): boolean
{
    if (source.kind === 'typeParam')
    {
        const binding = bindingOf(source, bindings);
        if (binding)
            return assignable(binding, target);
        if (target.kind === 'typeParam' && target.name === source.name)
            return true;
        if (target.kind === 'union' && target.members.some(member => assignable(source, member)))
            return true;
        if (target.kind !== 'typeParam')
            // Without a concrete binding, the best we can say is the constraint flows
            return !!source.constraint && assignable(source.constraint, target);
    }
    if (target.kind !== 'typeParam')
        return false;
    const binding = bindingOf(target, bindings);
    if (binding)
        return assignable(source, binding);
    // Unconstrained type param accepts anything; constrained → source must fit constraint
    return !target.constraint || assignable(source, target.constraint);
}

/** a conditional type that is still open may give either branch: a value of it must fit whichever it is, a value for it one of them */
export function isOpenConditionalAssignable<Kind>(source: Type<Kind>, target: Type<Kind>, assignable: Assignable<Kind>): boolean
{
    if (source.kind === 'conditional')
        return source === target || branches(source).every(branch => assignable(branch, target));
    return target.kind === 'conditional' && branches(target).some(branch => assignable(source, branch));
}

function branches<Kind>(type: ConditionalType<Kind>): Type<Kind>[]
{
    return [type.trueType, type.falseType];
}

/** whether `type` is, or may be, a type parameter itself (one further inside, `Box<T>`, does not make it one) */
function isParameterItself<Kind>(type: Type<Kind>): boolean
{
    if (type.kind === 'union' || type.kind === 'intersection')
        return type.members.some(member => isParameterItself(member));
    return type.kind === 'typeParam' || type.kind === 'conditional';
}

/**
 * Whether the branch of a conditional type still depends on a type parameter. `Box<T> extends Shape` does not when it holds whatever `T` is, nor
 * when it cannot hold for any `T`. `hasParameter` finds the type parameters written anywhere in a type (all their names, when given a set); `fits`
 * says whether a type extends the right side, its parameters bound as given.
 */
export function isConditionalOpen<Kind>(checkType: Type<Kind>, extendsType: Type<Kind>, hasParameter: (type: Type<Kind>, found?: Set<string>) => boolean, fits: (source: Type<Kind>, bindings: Map<string, Type<Kind>>) => boolean): boolean
{
    if (isParameterItself(checkType) || hasParameter(extendsType))
        return true;
    if (!hasParameter(checkType) || fits(checkType, new Map<string, Type<Kind>>()))
        return false;
    const names = new Set<string>();
    hasParameter(checkType, names);
    return fits(checkType, new Map<string, Type<Kind>>([...names].map((name): [string, Type<Kind>] => [name, anyType])));
}
