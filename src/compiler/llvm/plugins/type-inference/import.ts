import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { PipelineRunResult } from '../../../../pipeline/types.js';
import type { LLVMTypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { ImportDeclaration } from '../../../plugins/statements/import-declaration.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { getStandardLibrary, isStandardLibrary } from '../stdlib-handler.js';
import type { CompiledModuleInfo, ImportResolverContext } from '../../../semantic/plugins/resolve-import/root.js';
import { ImportResolverAnalyzer, resolveImportPath } from '../../../semantic/plugins/resolve-import/root.js';
import { asFailure } from '../../../../parser/parser.js';
import { lowerSemanticType } from './inferred-type.js';

export class LLVMTypeInferenceImportStatementPlugin
    extends extendWalker<'llvmInferType', LLVMTypeInferenceContext, LocatedASTNode, Located & ImportDeclaration, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMTypeInferenceAnalyzer>('llvmInferType', function (expression: LocatedASTNode): expression is Located & ImportDeclaration
    {
        return 'statementKind' in expression && expression.statementKind === 'import-declaration';
    },
        function (
            expression: Located & ImportDeclaration,
            context: LLVMTypeInferenceContext,
            walker: LLVMTypeInferenceAnalyzer
        ): PipelineRunResult<LocatedASTNode>
        {
            if (isStandardLibrary(expression.from))
            {
                const library = getStandardLibrary(expression.from);
                for (const specifier of expression.imports)
                {
                    // (a handle type, `FILE`: compile time only)
                    if (specifier.name === 'FILE')
                        continue;
                    const definition = library[specifier.name];
                    if (!definition)
                    {
                        if (!specifier.typeOnly)
                            context.reportUnrecoverableError(`Module ${expression.from} does not export ${specifier.name}`, expression.loc);
                        continue;
                    }

                    context.registerVariable({
                        name: specifier.alias ?? specifier.name,
                        exported: false,
                        mutable: false,
                        isExternal: true,
                        type: {
                            kind: 'native',
                            native: {
                                kind: 'function',
                                returnType: definition.returnType,
                                parameters: definition.parameters
                            }
                        },
                    });
                }
                return context;
            }

            const resolveImportContext = context.executedPhases.resolveImport as ImportResolverContext<LLVMIRType> | undefined;
            const moduleInfo = ensureModuleInfo(expression, context, resolveImportContext);

            if (!moduleInfo.success)
            {
                return asFailure(augmentResults(context, moduleInfo));
            }

            for (const x of expression.imports)
            {
                // `export * from './x'` (a barrel): the semantic phase merged the exports, nothing to bind here
                if (x.name === '*' && !x.alias)
                    continue;
                const exportType = moduleInfo.output!.exports[x.name];
                if (exportType === undefined)
                {
                    if (!x.typeOnly)
                    {
                        // a C function of a library whose signature cannot be represented says why
                        const reason = (moduleInfo.output as { unsupported?: Map<string, string> }).unsupported?.get(x.name);
                        context.reportUnrecoverableError(reason ? `Cannot import ${x.name} from ${expression.from.split('?')[0]}: ${reason}` : `Module ${expression.from} does not export ${x.name}`, expression.loc);
                    }
                }
                else
                {
                    const llvmType = lowerSemanticType(exportType, context);
                    if (!llvmType)
                    {
                        // type aliases / interfaces / unions are compile-time only: nothing to register
                        if (x.typeOnly || ['union', 'object', 'intersection', 'tuple', 'typeRef', 'conditional', 'literal', 'primitive'].includes(exportType.kind))
                            continue;
                        context.reportRecoverableError(`Cannot lower imported type '${x.name}' to LLVM`, expression.loc);
                        continue;
                    }
                    // `export const x = ..`: a global of the exporting module (a function declaration is a symbol with a body)
                    const isVariable = exportsVariable(moduleInfo.output!.program, x.name);
                    context.registerVariable({
                        name: x.alias ?? x.name,
                        exported: false,
                        mutable: false,
                        isExternal: true,
                        ...(isVariable ? { isGlobal: true, ssa: x.name } : {}),
                        type: llvmType,
                    } as never);
                }
            }

            return context;
        })
{ }

function ensureModuleInfo(
    expression: Located & ImportDeclaration,
    context: LLVMTypeInferenceContext,
    resolveImportContext?: ImportResolverContext<LLVMIRType>
): PipelineRunResult<CompiledModuleInfo<LLVMIRType>> 
{

    const resolvedPath = resolveImportPath(expression.from, resolveImportContext?.baseDir ?? process.cwd());

    const cachedResolved = context.modules.get(resolvedPath);
    if (cachedResolved)
        return cachedResolved;
    const cached = context.modules.get(expression.from);
    if (cached)
        return cached;

    return ImportResolverAnalyzer.importModule(resolvedPath, (context.executedPhases.resolveImport as ImportResolverContext<LLVMIRType>).options);
}

/** whether `name` is exported by `program` as a variable (`export const name = ..`, `export { name }`), not as a function or class */
function exportsVariable(program: { statements: unknown[] } | undefined, name: string): boolean
{
    type Declaration = { statementKind?: string; name?: unknown; exported?: boolean; declaration?: Declaration };
    for (const statement of (program?.statements ?? []) as Declaration[])
    {
        // (a listed declaration is a statement of its own, marked `exported` by the type inference of its module)
        const declaration = statement.statementKind === 'export-declaration' ? statement.declaration
            : statement.exported ? statement : undefined;
        if (declaration?.statementKind === 'variable-declaration' && declaration.name === name)
            return true;
    }
    return false;
}
