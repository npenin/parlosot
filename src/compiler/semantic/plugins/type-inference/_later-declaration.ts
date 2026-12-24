/** Resolves a type whose name the module declares further down: inference walks a file in order, so that name is not in scope yet. */
import type { Program } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { declareExport } from './_declare.js';
import { resolveTypeReference } from './_implicit-casts.js';
import type { Type } from './_types.js';

/** what each module declares under the names asked for; `undefined` for a name it does not declare (a type parameter) */
const declarations = new WeakMap<object, Map<string, Type<any> | undefined>>();

/** the type the module being inferred declares as `name`, wherever in the file that is */
export function lookupNamedType(name: string, context: TypeInferenceContext<any>): Type<any> | undefined
{
    const inScope = context.lookupVariable(name)?.type;
    const program = (context as unknown as { moduleProgram?: Program }).moduleProgram;
    if (inScope || !program)
        return inScope;
    let declared = declarations.get(program);
    if (!declared)
        declarations.set(program, declared = new Map());
    if (!declared.has(name))
        declared.set(name, declareExport(program, name, 0));
    return declared.get(name);
}

/** `resolveTypeReference`, through the names declared later as well */
export function resolveNamedType<Kind>(type: Type<Kind> | undefined, context: TypeInferenceContext<Kind>, depth = 0): Type<Kind> | undefined
{
    const resolved = resolveTypeReference(type, context);
    if (resolved || type?.kind !== 'typeRef' || type.modulePath || depth > 8)
        return resolved;
    if (type.base)
        return resolveNamedType(type.base, context, depth + 1);
    const declared = type.name ? lookupNamedType(type.name, context) as Type<Kind> | undefined : undefined;
    return declared === type ? undefined : resolveNamedType(declared, context, depth + 1);
}
