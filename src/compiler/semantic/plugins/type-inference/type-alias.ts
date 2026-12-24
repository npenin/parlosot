import { registerAliasParameters } from './_alias-arguments.js';
import type { TypeAliasDeclaration } from '../../../plugins/ecmascript/type-alias-declaration.js';
import type { TypeInferenceContext, TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Type } from './_types.js';
import type { Program } from '../../../../parser/statements/index.js';
import { noteWrittenAlias, registerTypeAliasType } from './_inheritance.js';
import { bindModuleReferences } from './_declare.js';
import { resolveTypeQuery } from './member.js';

/**
 * `type Modifiers<T> = A & { visibility?: ... }` is registered under its name (like an interface), so
 * `result: Modifiers<T>` resolves to the aliased type. Type parameters of a generic alias stay unresolved
 * references (members of them are looked up as `any`).
 */
export class TypeInferenceTypeAliasDeclarationPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & TypeAliasDeclaration<Type<any>>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (node: LocatedASTNode): node is Located & TypeAliasDeclaration<Type<any>>
        {
            return 'statementKind' in node && node.statementKind === 'type-alias-declaration';
        },
        function (statement, context)
        {
            const name = (statement.source as { name?: string; base?: { name?: string } }).name ?? (statement.source as { base?: { name?: string } }).base?.name;
            if (name && statement.type && !context.lookupVariable(name))
            {
                // (`type Name = keyof typeof table` is settled here, where `table` is in scope)
                const keys = (statement.type as { keyOf?: unknown }).keyOf ? resolveTypeQuery(statement.type, context) : undefined;
                const bound = keys ?? bindMemberReferences(statement.type, name, context);
                context.registerVariable({ name, type: bound, mutable: false, exported: false });
                registerTypeAliasType(name, bound);
                const source = (context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName;
                if (source)
                    noteWrittenAlias(source, name);
                const params = (statement.source as { typeParams?: { name?: string }[] }).typeParams;
                if (params?.length)
                    registerAliasParameters(name, params, type => bindMemberReferences(type, name, context));
            }
            return context;
        })
{
}

/**
 * `type K = typeof a | OtherAlias | { ... }`: the members that are bare names refer to declarations of THIS module. An importer of `K` cannot see
 * them (and would read their members as `any`), so they are bound here, while the module's names are in scope. A name that is not declared yet
 * (a recursive or later alias) stays a reference.
 */
function bindMemberReferences(type: Type<any>, selfName: string, context: TypeInferenceContext<any>): Type<any>
{
    // names of this module: in scope when declared above, else declared from the module's own program (the alias may come before them)
    const program = (context as unknown as { moduleProgram?: Program }).moduleProgram;
    return bindModuleReferences(type, selfName, context, program);
}
