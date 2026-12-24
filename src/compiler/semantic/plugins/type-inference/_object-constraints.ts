import { isBoxedTypeParamName, isObjectConstraint, isObjectTypeParamName, markBoxedGenerics, OBJECT_SUFFIX, registerObjectConstraints } from './_inheritance.js';

/**
 * Decides how the values of the constrained type parameters of a plain class or function are held. `T extends Shape` is a pointer to that object
 * if `Shape` is an object type, and else a tagged box, as an unconstrained parameter is. Binding a module (`_bind-type-params.ts`) cannot say: the
 * constraint may be declared in a module that is not parsed then. The first reader of the declaration calls this, whichever phase it belongs to.
 */

export interface GenericDeclaration
{
    name?: string;
    /** the parameters of a class */
    types?: unknown;
    /** the parameters of a function or a method */
    generic?: unknown;
    methods?: { generic?: unknown }[];
    modifiers?: { isNative?: boolean } | undefined;
}

type Parameter = { name?: string; constraint?: unknown };

/** the parameters of `declaration`, and of its methods, that nothing decided yet */
export function undecidedParameters(declaration: GenericDeclaration): Parameter[]
{
    // (a native class is copied for its type arguments: its values are held as they are)
    if (declaration.modifiers?.isNative)
        return [];
    const all = [declaration.types, declaration.generic, ...(declaration.methods ?? []).map(method => method.generic)].flatMap(list => (list ?? []) as Parameter[]);
    return all.filter(parameter => parameter.constraint && !isBoxedTypeParamName(parameter.name) && !isObjectTypeParamName(parameter.name));
}

/** `resolve` gives what a name in a constraint is declared as */
export function decideConstrainedParameters(declaration: GenericDeclaration, resolve: (name: string) => unknown): void
{
    const undecided = undecidedParameters(declaration);
    if (!undecided.length)
        return;
    const objects = undecided.filter(parameter => isObjectConstraint(parameter.constraint, resolve));
    markBoxedGenerics(declaration, objects, '$' + (declaration.name ?? '').replace(/[^A-Za-z0-9_]/g, '_') + OBJECT_SUFFIX);
    registerObjectConstraints(objects);
    markBoxedGenerics(declaration, undecided);
}
