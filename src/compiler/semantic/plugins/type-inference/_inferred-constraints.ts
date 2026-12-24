import type { TypeInferenceContext } from '../type-inference.js';
import { declareFromAnyModule } from './_declare.js';
import { decideConstrainedParameters, type GenericDeclaration } from './_object-constraints.js';

/** `decideConstrainedParameters` for a declaration being inferred: a constraint names what its scope has, else what any module declares */
export function decideInScope(declaration: unknown, context: TypeInferenceContext<any>): void
{
    decideConstrainedParameters(declaration as GenericDeclaration, name =>
    {
        const found = context.lookupVariable(name)?.type ?? declareFromAnyModule(context as never, name);
        // an imported name is a reference to the module that declares it
        return found?.kind === 'typeRef' && found.modulePath && found.name ? context.modules.get(found.modulePath)?.output?.exports[found.name] ?? found : found;
    });
}
