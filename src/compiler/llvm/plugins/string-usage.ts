import { templateOf } from '../../runtime-classes.js';
import { registeredErrorClasses } from '../../runtime-classes.js';
import { Expression, type ExpressionLite } from '../../../parser/expressions/expression.js';
import { runtimeDirectory as runtimeSourceDirectory, runtimeFile, runtimeUrl, fileUrlToPath } from '../../../shared/source-root.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import { CallExpression } from '../../../parser/expressions/call-expression.js';
import { ConstantExpression } from '../../../parser/expressions/constant-expression.js';
import type { MemberExpression } from '../../../parser/expressions/member-expression.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { UnaryExpression } from '../../../parser/expressions/unary-expression.js';
import type { TernaryExpression } from '../../../parser/expressions/ternary-expression.js';
import type { AssignmentExpression } from '../../../parser/expressions/assignment-expression.js';
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';

import type { TypeExpression } from '../../../parser/types.js';
import type { BlockStatement, ClassDeclaration, FunctionDeclaration, Program, Statement, VariableDeclaration } from '../../../parser/statements/index.js';
import { type ExtensionMetadata, type Located, type LocatedASTNode } from '../../../shared/extensions.js';
import { type AnalysisResult } from '../../../shared/SemanticAnalyzer.js';
import type { ExtensionLoader } from '../../../core/extension-loader/extension-loader.js';
import type { ImportDeclaration } from '../../plugins/statements/import-declaration.js';
import { getStdlibImportMap, type StdlibAnalysisContext } from './stdlib-usage.js';
import type { ISemanticContext } from '../../../shared/ISemanticContext.js';
import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import { augmentResults, extendWalker, PhaseHolder, type NoPhaseSupport, type PhaseSupport, type PipelineContext } from '../../../pipeline/index.js';
import { SemanticContext } from '../../../shared/SemanticContext.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { numberType, type Operator, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { NumberRuntimeMarker, numberRuntimeType } from '../../plugins/ecmascript-base/number-runtime.js';
import { ECMAScriptStringMarker } from '../../plugins/ecmascript-base/string.operators.js';
import { ecmascriptStringType } from '../../plugins/ecmascript-base/string.operators.js';


export interface LLVMStringUsageSummary
{
    usesStringType: boolean;
    usesStringLiteralHelper: boolean;
    usesStringToCStringHelper: boolean;
    usesNumberRuntime?: boolean;
}

/**
 * Context object that combines both the codegen context and the summary
 */
type StringAnalysisContext = ISemanticContext<LLVMIRType, 'llvm-string-usage'> & {
    // codeGen: LLVMCodeGenContext,
    stringUsage: LLVMStringUsageSummary;
}



/** host shims (`node:fs`, `node:process`, ...) live in the runtime directory but are written like user code */
function isHostShim(modulePath: string): boolean
{
    return /\/node-[a-z]+\.tsn$/.test(modulePath);
}

export class LLVMStringUsageAnalyzer
    extends PhaseHolder<LLVMIRType, 'llvm-string-usage', StringAnalysisContext, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMStringUsageAnalyzer>
    implements
    //  SemanticAnalyzer<LLVMIRType, StringAnalysisContext, LLVMStringUsageAnalyzer>,
    // PhaseHolder<LLVMIRType, 'llvm-string-usage', StringAnalysisContext, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMStringUsageAnalyzer>
    NoPhaseSupport<LocatedASTNode, LocatedASTNode, PipelineContext<any>, LocatedASTNode, Located & ExpressionLite>
{
    public readonly phaseRoot = 'llvm-string-usage';

    constructor()
    {
        super('llvm-string-usage');
    }

    firstTimeInitialize(loader: ExtensionLoader<LLVMIRType>): void
    {
        super.firstTimeInitialize(loader);
        this.pluginOverrideRegistry.registerPlugin(new StringUsageStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new StringUsageExpressionWalkerPlugin());
        // this.pluginOverrideRegistry.registerPlugin(new StringUsageConstantWalkerPlugin());
    }

    createContext(context: PipelineContext<any>): StringAnalysisContext
    {
        return Object.assign(new SemanticContext<'llvm-string-usage', LLVMIRType>(context.currentPhase, context.executedPhases.inferType as TypeInferenceContext<LLVMIRType>, context.executedPhases), {
            stringUsage: {
                usesStringType: false,
                usesStringLiteralHelper: false,
                usesStringToCStringHelper: false,
            }
        });
    }

    readonly metadata: ExtensionMetadata = {
        name: 'string-usage-analyzer',
        version: '1.0.0',
        description: 'Collects ECMAScript string usage for conditional helper emission'
    };

    readonly phase = 'llvm-string-usage';
    readonly priority = 1; // Run after stdlib-usage (priority 4)

    ['can_llvm-string-usage'](expression: LocatedASTNode, context: StringAnalysisContext, composer: LLVMStringUsageAnalyzer, previous?: Located & ExpressionLite): expression is Located & (Statement | ExpressionLite)
    {
        return this.can_walk(expression, context, composer ?? this, previous);
    }

    ['llvm-string-usage'](node: LocatedASTNode, context: StringAnalysisContext, composer: LLVMStringUsageAnalyzer, previous?: Located & ExpressionLite): AnalysisResult
    {
        if ('statementKind' in node && node.statementKind === 'program')
        {
            const summary: LLVMStringUsageSummary = {
                usesStringType: false,
                usesStringLiteralHelper: false,
                usesStringToCStringHelper: false
            };

            context.stringUsage = summary;
        }
        super.walk(node, context, composer ?? this, previous);

        if ('statementKind' in node && node.statementKind === 'program')
        {
            // exported functions: `string` in the signature is enough to need the string runtime
            for (const statement of (node as Located & Program<Located & Statement>).statements)
            {
                const declaration = (statement.statementKind === 'export-declaration' && 'declaration' in statement ? statement.declaration : statement) as Partial<FunctionDeclaration<any>> & { type?: string };
                if (declaration?.type !== 'function-declaration')
                    continue;
                if (this.isStringInternalType(declaration.returnType as Type<LLVMIRType> | undefined)
                    || declaration.parameters?.some(parameter => this.isStringInternalType(parameter.declaredType as Type<LLVMIRType> | undefined)))
                    this.markStringType(context.stringUsage);
            }
            this.injectCollectionsIfNeeded(node as Located & Program<Located & Statement>, context as StringAnalysisContext);
            this.injectJSObjectIfNeeded(node as Located & Program<Located & Statement>, context as StringAnalysisContext);
            this.injectExceptionsIfNeeded(node as Located & Program<Located & Statement>, context as StringAnalysisContext);
            this.injectHelpersIfNeeded(node as Located & Program<Located & Statement>, context as StringAnalysisContext, context.stringUsage);
        }

        return context;
    }

    /** `new Map(...)` / `new Set(...)` pull in the collections runtime (`collections.tsn`), which uses strings. */
    private injectCollectionsIfNeeded(node: Located & Program<Located & Statement>, context: StringAnalysisContext): void
    {
        const collectionsPath = runtimeUrl('collections.tsn');
        const sourceFileName = (context.executedPhases.parse as { sourceFileName?: string } | undefined)?.sourceFileName;
        const currentModulePath = sourceFileName?.startsWith('file://') ? fileUrlToPath(sourceFileName) : sourceFileName;
        if (currentModulePath === fileUrlToPath(collectionsPath))
            return;

        const used = new Set<string>();
        let usedRegExp = false;
        const seen = new Set<object>();
        const scan = (value: unknown): void =>
        {
            if (typeof value !== 'object' || value === null || seen.has(value))
                return;
            seen.add(value);
            const candidate = value as { type?: string; callExpression?: { method?: { name?: string; value?: unknown } } };
            if (candidate.type === ExpressionType.Instantiate)
            {
                const method = candidate.callExpression?.method;
                const name = typeof method?.name === 'string' ? method.name : typeof method?.value === 'string' ? method.value : undefined;
                if (name !== undefined && (templateOf(name) === 'Map' || templateOf(name) === 'Set'))
                    used.add(templateOf(name));
                else if (name === 'RegExp')
                    usedRegExp = true;
            }
            for (const child of Array.isArray(value) ? value : Object.values(value))
                scan(child);
        };
        for (const statement of node.statements)
            if ((statement as { statementKind?: string }).statementKind !== 'import-declaration')
                scan(statement);
            else if (!currentModulePath?.startsWith(runtimeSourceDirectory())
                // (not one the monomorphizer added for a template's own dependencies)
                && !(statement as { compilerAdded?: boolean }).compilerAdded
                && /^\.{1,2}\//.test(String((statement as Located & ImportDeclaration).from)))
            {
                // another module may hand us Maps / Sets (fields of its classes): their runtime must be known here
                used.add('Map');
                used.add('Set');
            }
        if (usedRegExp && currentModulePath !== runtimeFile('regexp.tsn'))
        {
            const regexpPath = runtimeUrl('regexp.tsn');
            context.stringUsage.usesStringType = true;
            if (!node.statements.some(st => st.statementKind === 'import-declaration' && (st as Located & ImportDeclaration).from === regexpPath))
                node.statements.unshift({
                    statementKind: 'import-declaration',
                    from: regexpPath,
                    imports: [{ alias: '#RegExp', name: 'RegExp' }],
                } as Located & ImportDeclaration);
        }
        if (!used.size)
            return;

        context.stringUsage.usesStringType = true;
        const hasIt = node.statements.some(st => st.statementKind === 'import-declaration'
            && (st as Located & ImportDeclaration).from === collectionsPath);
        if (!hasIt)
            node.statements.unshift({
                statementKind: 'import-declaration',
                from: collectionsPath,
                imports: [...used].map(name => ({ alias: `#${name}`, name })),
            } as Located & ImportDeclaration);
    }

    /**
     * Plain classes are ECMAScript objects (`JSObject`, js-object.tsn): any module that declares or instantiates
     * a plain class, or imports another module (which may hand it instances), pulls the runtime in.
     */
    private injectJSObjectIfNeeded(node: Located & Program<Located & Statement>, context: StringAnalysisContext): void
    {
        const runtimeDirectory = runtimeSourceDirectory();
        const sourceFileName = (context.executedPhases.parse as { sourceFileName?: string } | undefined)?.sourceFileName;
        const currentModulePath = sourceFileName?.startsWith('file://') ? fileUrlToPath(sourceFileName) : sourceFileName;
        if (currentModulePath?.startsWith(runtimeDirectory) && !isHostShim(currentModulePath))
            return;

        const jsObjectPath = runtimeUrl('js-object.tsn');
        let needed = false;
        const seen = new Set<object>();
        const scan = (value: unknown): void =>
        {
            if (needed || typeof value !== 'object' || value === null || seen.has(value))
                return;
            seen.add(value);
            const candidate = value as { type?: string; statementKind?: string; modifiers?: { isNative?: boolean }; callExpression?: { method?: { name?: string; value?: unknown } } };
            if (candidate.statementKind === 'class-declaration' && !candidate.modifiers?.isNative || candidate.statementKind === 'interface-declaration')
                needed = true;
            else if (candidate.type === ExpressionType.NewExpression && (candidate as { newType?: string }).newType === '{')
                needed = true;
            else if (candidate.type === ExpressionType.Instantiate)
            {
                const method = candidate.callExpression?.method;
                const name = typeof method?.name === 'string' ? method.name : typeof method?.value === 'string' ? method.value : undefined;
                if (name !== 'Map' && name !== 'Set' && name !== 'Uint8Array' && name !== 'ECMAScriptString' && name !== 'RegExp')
                    needed = true;
            }
            for (const child of Array.isArray(value) ? value : Object.values(value))
                scan(child);
        };
        for (const statement of node.statements)
        {
            const importDeclaration = statement as Located & ImportDeclaration;
            if (importDeclaration.statementKind === 'import-declaration' && /^\.{1,2}\//.test(String(importDeclaration.from)))
                needed = true;
            else if (importDeclaration.statementKind !== 'import-declaration')
                scan(statement);
        }
        if (!needed)
            return;
        const hasIt = node.statements.some(st => st.statementKind === 'import-declaration' && (st as Located & ImportDeclaration).from === jsObjectPath);
        if (!hasIt)
            node.statements.unshift({
                statementKind: 'import-declaration',
                from: jsObjectPath,
                imports: [{ alias: '#JSObject', name: 'JSObject' }],
            } as Located & ImportDeclaration);
    }

    /** a module that mentions `any` / `unknown` pulls in the `Value` runtime (tagged boxes), imported early so the emit order stays valid */
    private injectValueIfNeeded(node: Located & Program<Located & Statement>, context: StringAnalysisContext): void
    {
        const runtimeDirectory = runtimeSourceDirectory();
        const sourceFileName = (context.executedPhases.parse as { sourceFileName?: string } | undefined)?.sourceFileName;
        const currentModulePath = sourceFileName?.startsWith('file://') ? fileUrlToPath(sourceFileName) : sourceFileName;
        if (currentModulePath?.startsWith(runtimeDirectory) && !isHostShim(currentModulePath))
            return;

        let needed = false;
        const seen = new Set<object>();
        const scan = (value: unknown): void =>
        {
            if (needed || typeof value !== 'object' || value === null || seen.has(value))
                return;
            seen.add(value);
            const candidate = value as { kind?: string; name?: unknown };
            if (candidate.kind === 'primitive' && (candidate.name === 'any' || candidate.name === 'unknown'))
                needed = true;
            // the type parameters of plain generics (`T$box`) are tagged boxes
            if (typeof candidate.name === 'string' && candidate.name.endsWith('$box'))
                needed = true;
            for (const child of Array.isArray(value) ? value : Object.values(value))
                scan(child);
        };
        for (const statement of node.statements)
            if ((statement as { statementKind?: string }).statementKind !== 'import-declaration')
                scan(statement);
        const valuePath = runtimeUrl('value.tsn');
        if (needed && !node.statements.some(st => st.statementKind === 'import-declaration' && (st as Located & ImportDeclaration).from === valuePath))
        {
            context.stringUsage.usesStringType = true;
            node.statements.unshift({ statementKind: 'import-declaration', from: valuePath, imports: [{ alias: '#Value', name: 'Value' }] } as Located & ImportDeclaration);
        }
    }

    /** `try` / `throw` / `Error` / `TypeError` pull in the exception runtime and the standard error classes */
    private injectExceptionsIfNeeded(node: Located & Program<Located & Statement>, context: StringAnalysisContext): void
    {
        // (a module that names one of the standard error classes, error.tsn, gets them all)
        const errorClasses = registeredErrorClasses();
        const runtimeDirectory = runtimeSourceDirectory();
        const sourceFileName = (context.executedPhases.parse as { sourceFileName?: string } | undefined)?.sourceFileName;
        const currentModulePath = sourceFileName?.startsWith('file://') ? fileUrlToPath(sourceFileName) : sourceFileName;
        // host shims (`node:fs`, ...) live in the runtime directory but are written like user code: they may throw
        if (currentModulePath?.startsWith(runtimeDirectory) && !isHostShim(currentModulePath))
            return;

        let usesExceptions = false, usesError = false;
        const seen = new Set<object>();
        const scan = (value: unknown): void =>
        {
            if (typeof value !== 'object' || value === null || seen.has(value))
                return;
            seen.add(value);
            const candidate = value as { type?: string; statementKind?: string; operator?: string; name?: unknown; callExpression?: { method?: { name?: unknown; value?: unknown } } };
            if (candidate.statementKind === 'try' || candidate.type === 'unary' && candidate.operator === 'throw')
                usesExceptions = true;
            if (candidate.type === 'param' && errorClasses.has(String(candidate.name)))
                usesError = true;
            if (candidate.type === ExpressionType.Instantiate && (errorClasses.has(String(candidate.callExpression?.method?.name)) || errorClasses.has(String(candidate.callExpression?.method?.value))))
                usesError = true;
            for (const child of Array.isArray(value) ? value : Object.values(value))
                scan(child);
        };
        for (const statement of node.statements)
            if ((statement as { statementKind?: string }).statementKind !== 'import-declaration')
                scan(statement);
        if (!usesExceptions && !usesError)
            return;

        const exceptionsPath = runtimeUrl('exceptions.tsn');
        const errorPath = runtimeUrl('error.tsn');
        const imports = (from: string): boolean => node.statements.some(st => st.statementKind === 'import-declaration' && (st as Located & ImportDeclaration).from === from);
        context.stringUsage.usesStringType = true;
        if (!imports(errorPath))
        {
            // (but not a name the module declares itself)
            const own = new Set(node.statements.map(st => ((st as { declaration?: unknown }).declaration ?? st) as { statementKind?: string; name?: unknown })
                .filter(st => st.statementKind === 'class-declaration').map(st => st.name));
            node.statements.unshift({ statementKind: 'import-declaration', from: errorPath, imports: [...errorClasses].filter(name => !own.has(name)).map(name => ({ alias: name, name })) } as Located & ImportDeclaration);
        }
        if (usesExceptions && !imports(exceptionsPath))
            node.statements.unshift({ statementKind: 'import-declaration', from: exceptionsPath, imports: [{ alias: '#ExceptionRuntime', name: 'ExceptionRuntime' }] } as Located & ImportDeclaration);
    }

    private injectHelpersIfNeeded(node: Located & Program<Located & Statement>, context: StringAnalysisContext, summary: LLVMStringUsageSummary): void
    {
        if (!summary.usesStringType && !summary.usesStringLiteralHelper && !summary.usesStringToCStringHelper)
        {
            return;
        }

        const alreadyDefinesClass = (name: string): boolean => node.statements.some(statement =>
        {
            const declaration: unknown = statement.statementKind === 'export-declaration' && 'declaration' in statement
                ? statement.declaration
                : statement;
            return typeof declaration === 'object'
                && declaration !== null
                && 'statementKind' in declaration
                && declaration.statementKind === 'class-declaration'
                && (declaration as Located & ClassDeclaration<any>).name === name;
        });
        const stringModulePath = runtimeUrl('string.ts');
        const sourceFileName = (context.executedPhases.parse as { sourceFileName?: string } | undefined)?.sourceFileName;
        const currentModulePath = sourceFileName?.startsWith('file://')
            ? fileUrlToPath(sourceFileName)
            : sourceFileName;
        const isCurrentModule = (moduleUrl: string): boolean => currentModulePath === fileUrlToPath(moduleUrl);
        const alreadyDefinesStringClass = alreadyDefinesClass('ECMAScriptString') || isCurrentModule(stringModulePath);
        const alreadyImportsStringClass = node.statements.some((statement) =>
        {
            if (statement.statementKind !== 'import-declaration')
            {
                return false;
            }

            const importDecl = statement as Located & ImportDeclaration;
            if (importDecl.from !== stringModulePath)
            {
                return false;
            }

            return importDecl.from == stringModulePath && importDecl.imports.some((spec) => spec.name === 'ECMAScriptString');
        });
        if (!alreadyDefinesStringClass && !alreadyImportsStringClass)
        {
            node.statements.unshift({
                statementKind: 'import-declaration',
                from: stringModulePath,
                imports: [{ alias: '#ECMAScriptString', name: 'ECMAScriptString' }]
            } as Located & ImportDeclaration);
        }

        if (summary.usesNumberRuntime)
        {
            const numberRuntimePath = runtimeUrl('number-string.tsn');
            const hasIt = node.statements.some(st => st.statementKind === 'import-declaration'
                && (st as Located & ImportDeclaration).from === numberRuntimePath);
            if (!hasIt)
                node.statements.unshift({
                    statementKind: 'import-declaration',
                    from: numberRuntimePath,
                    imports: [{ alias: '#NumberRuntime', name: 'NumberRuntime' }]
                } as Located & ImportDeclaration);
        }

        // const contextWithHelper = context as { __ecmascriptStringHelperDeclared?: boolean };
        // if (summary.usesStringLiteralHelper && !contextWithHelper.__ecmascriptStringHelperDeclared)
        // {
        //     declareStandardLibraryExternal(context.codeGen.module, 'std:libc', 'malloc');
        //     declareStandardLibraryExternal(context.codeGen.module, 'std:libc', 'memcpy');

        //     context.codeGen.module?.declareCustomFunction(
        //         `define %class.string* @__ecmascript_string_literal(i8* %data, i32 %len) {\n` +
        //         `entry:\n` +
        //         `  %str_raw = call i8* @malloc(i32 16)\n` +
        //         `  %str = bitcast i8* %str_raw to %class.string*\n` +
        //         `  %buf = call i8* @malloc(i32 %len)\n` +
        //         `  call i8* @memcpy(i8* %buf, i8* %data, i32 %len)\n` +
        //         `  %buf_ptr = getelementptr %class.string, %class.string* %str, i32 0, i32 0\n` +
        //         `  store i8* %buf, i8** %buf_ptr\n` +
        //         `  %len_ptr = getelementptr %class.string, %class.string* %str, i32 0, i32 1\n` +
        //         `  store i32 %len, i32* %len_ptr\n` +
        //         `  ret %class.string* %str\n` +
        //         `}`
        //     );

        //     contextWithHelper.__ecmascriptStringHelperDeclared = true;
        // }

        // contextWithFlags.__ecmascriptStringHelpersInjected = true;
    }

    public isStringInternalType(type: Type<LLVMIRType> | undefined): boolean
    {
        if (!type)
        {
            return false;
        }

        if (typeof type === 'object' && 'kind' in type)
        {
            if (type.kind === 'primitive' && type.name === 'string')
                return true;
            // what a specialized generic, or a module that imports the string class, calls `string`
            if (type.kind === 'class' && type.name === 'String')
                return true;
            if (type.kind === 'literal' && type.parent.kind === 'primitive' && type.parent.name === 'string')
                return true;
        }

        return false;
    }

    public markStringType(summary: LLVMStringUsageSummary): void
    {
        summary.usesStringType = true;
    }

    public markStringLiteral(summary: LLVMStringUsageSummary): void
    {
        summary.usesStringLiteralHelper = true;
        summary.usesStringType = true;
    }

    public markStringToCString(summary: LLVMStringUsageSummary): void
    {
        summary.usesStringToCStringHelper = true;
        summary.usesStringType = true;
    }

    // Override handlers to add string-specific logic

    // Traversal hooks now live in override plugins registered in the constructor.
}
const i8PtrType: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };

class StringUsageStatementWalkerPlugin<TType>
    implements PhaseSupport<'llvm-string-usage', StringAnalysisContext, LocatedASTNode, Located & Statement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMStringUsageAnalyzer>
{

    ['can_llvm-string-usage'](expression: LocatedASTNode): expression is Located & Statement
    {
        return 'statementKind' in expression
            && (expression.statementKind === 'variable-declaration'
                || expression.statementKind === 'function-declaration'
                || expression.statementKind === 'class-declaration');
    }

    ['llvm-string-usage'](statement: LocatedASTNode, context: StringAnalysisContext, composer: LLVMStringUsageAnalyzer): AnalysisResult
    {
        if ('statementKind' in statement)
        {
            if (statement.statementKind === 'variable-declaration')
            {
                const decl = statement as Located & VariableDeclaration<any>;
                const declaredType = decl.declaredType;
                if (declaredType && composer.isStringInternalType(declaredType))
                {
                    composer.markStringType(context.stringUsage);
                }
                const inferredType = decl.initializer ? context.getType(decl.initializer) : undefined;
                if (inferredType && composer.isStringInternalType(inferredType))
                {
                    composer.markStringType(context.stringUsage);
                }
                if (decl.initializer)
                {
                    augmentResults(context, composer.walk(decl.initializer as Located & Expression, context, composer));
                }
                return context;
            }

            if (statement.statementKind === 'class-declaration')
            {
                const cls = statement as Located & ClassDeclaration<any>;
                // `class D extends makeBase(..)`: the call (and its string literals) runs when the class is created
                const baseCall = cls.extends as unknown as { type?: string } | undefined;
                if (baseCall?.type === 'call')
                    augmentResults(context, composer.walk(baseCall as Located & Expression, context, composer));
                for (const prop of cls.properties)
                {
                    if (composer.isStringInternalType(prop.type))
                    {
                        composer.markStringType(context.stringUsage);
                    }
                }
                const classConstructor = cls.constructor;
                if (classConstructor)
                {
                    for (const param of (classConstructor as unknown as { parameters: { declaredType?: Type<any> }[] }).parameters)
                    {
                        if (composer.isStringInternalType(param.declaredType))
                        {
                            composer.markStringType(context.stringUsage);
                        }
                    }
                    augmentResults(context, composer.walk(classConstructor.body as Located & BlockStatement<any>, context, composer));
                }
                for (const method of cls.methods)
                {
                    if (method.returnType && composer.isStringInternalType(method.returnType))
                    {
                        composer.markStringType(context.stringUsage);
                    }
                    for (const param of (method as unknown as { parameters: { declaredType?: Type<any> }[] }).parameters)
                    {
                        if (composer.isStringInternalType(param.declaredType))
                        {
                            composer.markStringType(context.stringUsage);
                        }
                    }
                    // an abstract method has no body
                    if (method.body)
                        augmentResults(context, composer.walk(method.body as Located & BlockStatement<any>, context, composer));
                }
            }
        }

        if ('type' in statement && statement.type === 'function-declaration')
        {
            const fn = statement as Located & FunctionDeclaration<any>;
            if (fn.returnType && composer.isStringInternalType(fn.returnType))
            {
                composer.markStringType(context.stringUsage);
            }
            for (const param of fn.parameters)
            {
                if (composer.isStringInternalType(param.declaredType))
                {
                    composer.markStringType(context.stringUsage);
                }
            }
            const bodyStatements = fn.body?.statements;
            if (bodyStatements)
            {
                for (let stmt = 0; stmt < bodyStatements.length; stmt++)
                {
                    const newStmt = composer.walk(bodyStatements[stmt] as Located & Statement, context, composer);
                    if (newStmt.output && newStmt.output !== bodyStatements[stmt] as any)
                    {
                        bodyStatements[stmt] = newStmt.output as any;
                    }
                    augmentResults(context, newStmt);
                }
            }
            return context;
        }

        return context;
    }
}

class StringUsageExpressionWalkerPlugin<TType>
    extends extendWalker<'llvm-string-usage', StringAnalysisContext, LocatedASTNode, Located & ExpressionLite, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMStringUsageAnalyzer>('llvm-string-usage',
        function (expression: LocatedASTNode): expression is Located & ExpressionLite
        {
            return 'type' in expression && [
                ExpressionType.ConstantExpression,
                ExpressionType.CallExpression,
                ExpressionType.BinaryExpression,
                ExpressionType.UnaryExpression,
                ExpressionType.TernaryExpression,
                ExpressionType.AssignmentExpression,
                ExpressionType.HeldReference,
                ExpressionType.MemberExpression,
                ExpressionType.LambdaExpression,
                ExpressionType.NewExpression,
                'type-expression'
            ].includes(expression.type);
        },
        function (expression: Located & ExpressionLite, context: StringAnalysisContext, composer: LLVMStringUsageAnalyzer): AnalysisResult
        {
            const isLoweredCString = (expression as ExpressionLite & { llvmCString?: boolean }).llvmCString === true;
            // a call or a member read is typed by inferType only, this phase has no type of its own for it
            const inferredTypes = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType>;
            const exprType = isLoweredCString ? undefined : context.getType(expression) ?? inferredTypes.getType(expression);
            if (!isLoweredCString && exprType && composer.isStringInternalType(exprType))
            {
                composer.markStringType(context.stringUsage);
            }

            if (!isLoweredCString && expression.type === ExpressionType.ConstantExpression)
            {
                const constExpr = expression as Located & ConstantExpression<any>;
                if (typeof constExpr.value === 'string')
                {
                    composer.markStringLiteral(context.stringUsage);
                }
            }

            switch (expression.type)
            {
                case 'type-expression':
                    {
                        const e = expression as Located & TypeExpression<Type<unknown>>;
                        const internal = (e as unknown as { internalType: Type<any> }).internalType;
                        if (internal.kind === 'primitive' && internal.name === 'string')
                        {
                            context.stringUsage.usesStringType = true;
                        }
                        context.pass(e);
                    }
                    break;
                case ExpressionType.ConstantExpression:
                    {
                        const c = expression as Located & ConstantExpression<any>;
                        if (c.value === NumberRuntimeMarker)
                        {
                            context.stringUsage.usesNumberRuntime = true;
                            composer.markStringType(context.stringUsage);
                            const result = { type: ExpressionType.ParameterExpression, name: '#NumberRuntime' } as ParameterExpression<any> & Located;
                            (context.executedPhases.inferType as TypeInferenceContext<LLVMIRType>).setType(result, numberRuntimeType);
                            return context.pass(result);
                        }
                        if (c.value === ECMAScriptStringMarker)
                        {
                            const result = { type: ExpressionType.ParameterExpression, name: '#ECMAScriptString' } as ParameterExpression<any> & Located;
                            (context.executedPhases.inferType as TypeInferenceContext<LLVMIRType>).setType(result, ecmascriptStringType);
                            return context.pass(result);
                        }
                    }
                    break;
                case ExpressionType.CallExpression:
                    {
                        let callExpr = expression as Located & CallExpression<any, any>;
                        // JS globals typed natively in inferType (`String.fromCharCode`, `parseInt`): box them to `NumberRuntime` here
                        {
                            const src = callExpr.source as { type?: string; name?: unknown } | undefined;
                            const meth = callExpr.method as { type?: string; name?: unknown; value?: unknown };
                            const isFromCharCode = src?.type === ExpressionType.ParameterExpression && src.name === 'String'
                                && meth.type === ExpressionType.ConstantExpression && (meth.value === 'fromCharCode' || meth.value === 'fromCodePoint');
                            const isParseInt = !src && meth.type === ExpressionType.ParameterExpression && meth.name === 'parseInt';
                            // `parseFloat(s)` / `Number(s)` (`tsn_toNumber`): the NumberRuntime method of that meaning
                            const textParser = !src && meth.type === ExpressionType.ParameterExpression
                                ? meth.name === 'parseFloat' ? 'parseFloat' : meth.name === 'tsn_toNumber' ? 'toNumber' : undefined : undefined;
                            if (isFromCharCode || isParseInt || textParser)
                            {
                                const inferred = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType>;
                                context.stringUsage.usesNumberRuntime = true;
                                composer.markStringType(context.stringUsage);
                                const runtime = { type: ExpressionType.ParameterExpression, name: '#NumberRuntime', loc: callExpr.loc } as unknown as ParameterExpression<any> & Located;
                                inferred.setType(runtime, numberRuntimeType);
                                callExpr.source = runtime as any;
                                callExpr.method = Object.assign(new ConstantExpression(textParser ?? (isParseInt ? 'parseInt' : 'fromCharCode')), { loc: callExpr.loc }) as any;
                                if (isParseInt && callExpr.arguments.length === 1)
                                {
                                    const radix = Object.assign(new ConstantExpression(10), { loc: callExpr.loc });
                                    inferred.setType(radix as any, numberType as any);
                                    (callExpr.arguments as unknown[]).push(radix);
                                }
                            }
                        }
                        if (callExpr.source)
                        {
                            const newSource = composer.walk(callExpr.source as ExpressionLite as Located & ExpressionLite, context, composer);
                            augmentResults(context, newSource);
                            if (newSource.output && newSource.output !== callExpr.source as any)
                                callExpr.source = newSource.output as any;
                        }
                        const methodView = callExpr.method as unknown as { type?: string; value?: unknown };
                        if (methodView.type !== ExpressionType.ConstantExpression
                            || typeof methodView.value !== 'string')
                        {
                            augmentResults(context, composer.walk(callExpr.method as ExpressionLite as Located & ExpressionLite, context, composer));
                        }
                        const importMap = getStdlibImportMap(context as unknown as StdlibAnalysisContext);
                        const methodName = methodView.type === 'const' && typeof methodView.value === 'string' ? methodView.value : undefined;
                        const importInfo = methodName ? importMap?.get(methodName) : undefined;

                        for (let i = 0; i < callExpr.arguments.length; i++)
                        {
                            const arg = callExpr.arguments[i];
                            if (!arg)
                            {
                                continue;
                            }

                            const paramType = importInfo?.parameters?.[i];
                            const argType = context.getType(arg);

                            //     if (paramType === 'i8*')
                            //     {
                            //         if (argType?.kind === 'ptr' && argType.to.kind === 'struct' && argType.to.name === 'class.string')
                            //         {
                            //             const ecmastring = new InstantiateExpression(new CallExpression(null as any, new ConstantExpression('ECMAScriptString'), [arg as StrictExpressions], false));

                            //             const bufferAccess = new MemberExpressionNode(
                            //                 ecmastring,
                            //                 new ParameterExpression('buffer') as any,
                            //                 false
                            //             );
                            //             context.setType(bufferAccess as any, i8PtrType);
                            //             callExpr.arguments[i] = bufferAccess as any;
                            //             composer.markStringToCString(context.stringUsage);
                            //         }
                            //         else if (argType?.kind === 'array' && argType.elementType.kind === 'i8')
                            //         {

                            //             const castExpr = new AsExpression(arg as any, {
                            //                 kind: TypeKind.Pointer,
                            //                 type: 'type-expression',
                            //                 name: 'i8*',
                            //                 internalType: i8PtrType
                            //             });
                            //             context.setType(castExpr as any, i8PtrType);
                            //             callExpr.arguments[i] = castExpr as any;
                            //         }
                            //     }

                            const newArg = composer.walk(arg as ExpressionLite as Located & ExpressionLite, context, composer);
                            augmentResults(context, newArg);
                            if (newArg.output && newArg.output !== arg as any)
                                callExpr.arguments[i] = newArg.output as any;
                        }

                        return context.pass(callExpr);
                    }
                case ExpressionType.BinaryExpression:
                    {
                        const binaryExpr = expression as Located & BinaryExpression<Located & ExpressionLite> & { overloads?: Operator<any, ExpressionLite>[] };
                        augmentResults(context, composer.walk(binaryExpr.left, context, composer));
                        if (binaryExpr.overloads?.some(op => op.type === 'infix' && op.parameters[1]?.parsingMode !== 'type'))
                            augmentResults(context, composer.walk(binaryExpr.right, context, composer));
                        break;
                    }
                case ExpressionType.UnaryExpression:
                    {
                        const unaryExpr = expression as Located & UnaryExpression;
                        augmentResults(context, composer.walk(unaryExpr.operand as ExpressionLite as Located & ExpressionLite, context, composer));
                        break;
                    }
                case ExpressionType.TernaryExpression:
                    {
                        const ternaryExpr = expression as Located & TernaryExpression;
                        augmentResults(context, composer.walk(ternaryExpr.first as ExpressionLite as Located & ExpressionLite, context, composer));
                        augmentResults(context, composer.walk(ternaryExpr.second as ExpressionLite as Located & ExpressionLite, context, composer));
                        augmentResults(context, composer.walk(ternaryExpr.third as ExpressionLite as Located & ExpressionLite, context, composer));
                        break;
                    }
                case ExpressionType.HeldReference:
                    augmentResults(context, composer.walk((expression as unknown as { body: Located & ExpressionLite }).body, context, composer));
                    break;
                case ExpressionType.AssignmentExpression:
                    {
                        const assignExpr = expression as Located & AssignmentExpression<Expression>;
                        augmentResults(context, composer.walk(assignExpr.left as ExpressionLite as Located & ExpressionLite, context, composer));
                        augmentResults(context, composer.walk(assignExpr.right as ExpressionLite as Located & ExpressionLite, context, composer));
                        break;
                    }
                case ExpressionType.MemberExpression:
                    {
                        const memberExpr = expression as Located & MemberExpression<any, any, any>;
                        augmentResults(context, composer.walk(memberExpr.source as ExpressionLite as Located & ExpressionLite, context, composer));
                        const isPropertyName = memberExpr.member.type === ExpressionType.ConstantExpression
                            && typeof (memberExpr.member as ConstantExpression<unknown>).value === 'string';
                        if (!isPropertyName)
                            augmentResults(context, composer.walk(memberExpr.member as ExpressionLite as Located & ExpressionLite, context, composer));
                        break;
                    }
                case ExpressionType.LambdaExpression:
                    {
                        const lambdaExpr = expression as any;
                        if (lambdaExpr.body)
                        {
                            augmentResults(context, composer.walk(lambdaExpr.body as ExpressionLite as Located & ExpressionLite, context, composer));
                        }
                        break;
                    }
                case ExpressionType.NewExpression:
                    {
                        const newExpr = expression as any;
                        const initializers: unknown[] | undefined = newExpr.init;
                        if (initializers)
                            for (const initExpr of initializers)
                            {
                                augmentResults(context, composer.walk(initExpr as ExpressionLite as Located & ExpressionLite, context, composer));
                            }
                        break;
                    }
                default:
                    break;
            }

            return context;
        })
{
}
