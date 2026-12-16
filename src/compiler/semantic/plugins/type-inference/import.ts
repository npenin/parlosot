import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { ImportDeclaration } from '../../../plugins/statements/import-declaration.js';
import type { Type } from './_types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { Program } from '../../../../parser/statements/index.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { Compiler } from '../../../compiler.js';
import fs from 'node:fs';
import path from 'node:path';
import type { CompiledModuleInfo, ImportResolverContext } from '../resolve-import/root.js';
import { ImportResolverAnalyzer, resolveImportPath } from '../resolve-import/root.js';

export class TypeInferenceImportStatementPlugin
    extends extendWalker<'inferType', TypeInferenceContext<Type<any>>, LocatedASTNode, Located & ImportDeclaration, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType', function (expression: LocatedASTNode): expression is Located & ImportDeclaration
    {
        return 'statementKind' in expression && expression.statementKind === 'import-declaration';
    },
        function (
            expression: Located & ImportDeclaration,
            context: TypeInferenceContext<Type<any>>,
            walker: TypeInferenceAnalyzer<any>
        ): PipelineRunResult<LocatedASTNode>
        {
            const resolveImportContext = context.executedPhases.resolveImport as ImportResolverContext<Type<any>> | undefined;
            const moduleInfo = ensureModuleInfo(expression, context, resolveImportContext);

            for (const x of expression.imports)
            {
                if (!moduleInfo?.success)
                {
                    context.reportWarning(`Module ${expression.from} could not be resolved`, expression.loc);
                    continue;
                }

                const exportType = moduleInfo.output!.exports[x.name];
                if (exportType === undefined)
                {
                    context.reportWarning(`Module ${expression.from} does not export ${x.name}`, expression.loc);
                    continue;
                }

                context.registerVariable({
                    name: x.alias ?? x.name,
                    exported: false,
                    mutable: false,
                    isExternal: true,
                    type: exportType,
                    // the name of a class (under any alias) stands for the class itself
                    classBinding: exportType.kind === 'class' && exportType.name === x.name,
                } as Parameters<typeof context.registerVariable>[0]);
            }

            return context.pass(expression);
        })
{ }

function ensureModuleInfo(
    expression: Located & ImportDeclaration,
    context: TypeInferenceContext<Type<any>>,
    resolveImportContext?: ImportResolverContext<Type<any>>
): PipelineRunResult<CompiledModuleInfo<any>> | undefined
{
    const cached = context.modules.get(expression.from);
    if (cached)
        return cached;

    const resolvedPath = resolveImportContext?.baseDir
        ? resolveImportPath(expression.from, resolveImportContext.baseDir)
        : expression.from;

    const cachedResolved = resolvedPath && resolvedPath !== expression.from ? context.modules.get(resolvedPath) : undefined;
    if (cachedResolved)
    {
        context.modules.set(expression.from, cachedResolved);
        return cachedResolved;
    }

    if (!resolvedPath || resolvedPath === expression.from)
        return undefined;

    try
    {

        const resolved = ImportResolverAnalyzer.importModule(resolvedPath, resolveImportContext?.options!)

        context.modules.set(expression.from, resolved);
        return resolved;
    }
    catch (error)
    {
        context.reportWarning(`Could not load module ${expression.from}: ${error instanceof Error ? error.message : String(error)}`, expression.loc);
        return undefined;
    }
}
