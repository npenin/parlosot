import { TypeInferenceYieldStatementWalkerPlugin } from './type-inference/generator.js';
import { TypeInferenceHeldReferenceWalkerPlugin } from './type-inference/held-reference.js';
import { boxOptionalDeclarations } from './type-inference/_optional-parameters.js';
import { formatPosition, type PhaseName, type PhaseSupport, type ScopeInit } from "../../../pipeline/index.js";
import type { ISemanticContext } from "../../../shared/ISemanticContext.js";

/**
 * Context for type inference walking
 */
export interface TypeInferenceContext<TNative, TPhase extends PhaseName = 'inferType'> extends ISemanticContext<TNative, TPhase>
{
    resolveGeneric?<TType1 extends Type<TNative>>(func: TType1, ...args: (ExpressionLite)[] | Type<TNative>[]): TType1;
    /** `resolveGeneric` with the arguments as an array (no rest parameter: what the natively compiled dialect calls) */
    resolveGenericOf?<TType1 extends Type<TNative>>(func: TType1, args: (ExpressionLite)[] | Type<TNative>[]): TType1;
    findOverload?(loc: MaybeLocated, functions: { parameters: { type: Type<TNative> }[] }[], ...args: ExpressionLite[]): { returnType: Type<TNative> };
    /** `findOverload` with the arguments as an array (no rest parameter: what the natively compiled dialect calls) */
    findOverloadOf?(loc: MaybeLocated, functions: { parameters: { type: Type<TNative> }[] }[], args: ExpressionLite[]): { returnType: Type<TNative> };
    functionStack?: { name: string, modifiers: Partial<Modifiers>, returnTypes: (Type<TNative> | undefined)[] }[];
    modules: Map<string, PipelineRunResult<CompiledModuleInfo<TNative>>>;
    operators: OperatorRegistry<TNative>;

    addUpcomingFact(fact: NarrowingFact<TNative>): void;
    takeUpcomingFact(): NarrowingFact<TNative>[];
}

export type TypeInference<TOutput extends LocatedASTNode, TTypeKind, TPhase extends PhaseName = 'inferType'> = PhaseSupport<TPhase, TypeInferenceContext<TTypeKind, TPhase>, LocatedASTNode, TOutput, TTypeKind>

import { TypeInferenceVariableDeclarationWalkerPlugin } from './type-inference/variable-declaration.js';
import { TypeInferenceFunctionDeclarationWalkerPlugin } from './type-inference/function-declaration.js';
import { TypeInferenceBlockStatementWalkerPlugin } from './type-inference/block.js';
import { TypeInferenceReturnStatementWalkerPlugin } from './type-inference/return-statement.js';
import { TypeInferenceCallExpressionWalkerPlugin } from './type-inference/call.js';
import { TypeInferenceBinaryExpressionWalkerPlugin } from './type-inference/binary.js';
import { TypeInferenceUnaryExpressionWalkerPlugin } from './type-inference/unary.js';
import { TypeInferenceTernaryExpressionWalkerPlugin } from './type-inference/ternary.js';
import { TypeInferenceAssignmentExpressionWalkerPlugin } from './type-inference/assignment.js';
import { TypeInferenceMemberExpressionWalkerPlugin } from './type-inference/member.js';
import { TypeInferenceConstantExpressionWalkerPlugin } from './type-inference/constant.js';
import { TypeInferenceClassDeclarationPlugin } from './type-inference/class.js';
import { TypeInferenceParameterExpressionWalkerPlugin } from './type-inference/parameter.js';
import { TypeInferenceLambdaExpressionWalkerPlugin } from './type-inference/lambda.js';
import { TypeInferenceNewExpressionWalkerPlugin } from './type-inference/new.js';
import { TypeInferenceInstantiateExpressionWalkerPlugin } from './type-inference/instantiate.js';
import { TypeInferenceForStatementWalkerPlugin } from './type-inference/for-statement.js';
import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import { SemanticContext } from '../../../shared/SemanticContext.js';
import { PhaseHolder, type PipelineContext, type PipelineRunResult } from '../../../pipeline/types.js';
import type { Located, LocatedASTNode, MaybeLocated } from '../../../shared/extensions.js';
import { ExpressionType, TernaryExpression, type ExpressionLite, type IdentifierExpression } from '../../../parser/expressions/index.js';
import type { ExtensionLoader } from '../../../shared/extension-loader.js';
import { monomorphizeNativeGenerics } from './type-inference/_monomorphize.js';
import type { TemplateHost } from './type-inference/_templates.js';
import { declaredName } from './type-inference/_templates.js';
import { sourceNameOf } from './resolve-import/export-origin.js';
import { ModuleScheduler } from '../../module-scheduler.js';
import { resolveImportPath } from './resolve-import/root.js';
import fs from 'node:fs';
import path from 'node:path';
import type { Program } from '../../../parser/statements/index.js';
import type { ImportSpecifier } from '../../plugins/statements/import-declaration.js';
import { anyType, booleanType, BuiltInTypes, neverType, undefinedType, unknownType, voidType, type FunctionType, type ImplicitOperator, type Operator, type Type, type TypeParam, numberType, stringType, type PrimitiveType } from './type-inference/_types.js';
// import { operators as numberOperators } from "../../plugins/ecmascript-base/number.js";
// import { operators as stringOperators } from "../../plugins/ecmascript-base/string.js";
// import { operators as booleanOperators } from "../../plugins/ecmascript-base/boolean.js";
// import { operators as u32Operators } from "../../plugins/ecmascript-base/u32.js";
// import { operators as i1Operators } from "../../plugins/ecmascript-base/i1.js";
// import { operators as u8Operators } from "../../plugins/ecmascript-base/u8.js";
import { collectPendingDeclarations } from './type-inference/_pending.js';
import { TypeInferenceTryStatementPlugin } from './type-inference/try.js';
import { TypeInferenceInterfaceDeclarationPlugin, activateNamedTypes, resolveDeclared } from './type-inference/interface.js';
import { TypeInferenceTypeAliasDeclarationPlugin } from './type-inference/type-alias.js';
import { bindAliasParam, lookupTypeAliasParams } from "./type-inference/_inheritance.js";
import { declareFromAnyModule } from './type-inference/_declare.js';
import { findOverload, findOverloadFor, setLookupCastOperators, specializeClass, specializeFunction, specializeTypeRef, substituteTypeParams } from "./type-inference/_type-match.js";
import type { CompiledModuleInfo, ImportResolverContext } from "./resolve-import/root.js";
import type { CompilationOptions } from "../../index.js";
import { TypeInferenceOperatorWalkerPlugin, TypeInferenceTypeExpressionWalkerPlugin } from "./type-inference/type-expression.js";
import type { VariableInfo } from "../../../parser/types.js";
// import { MandatoryType } from "../../plugins/ecmascript/mandatory-chaining.js";
import { TypeInferenceSwitchStatementPlugin } from "./type-inference/switch-statement.js";
import { TypeInferenceIfStatementWalkerPlugin } from "./type-inference/if-statement.js";
import { OperatorRegistry } from "../../../shared/operator-registry.js";
import type { NarrowingFact } from "./type-inference/_narrowing.js";
import { parseModifiers, type Modifiers } from "../../plugins/statements/class-member-utils.js";
import { TypeInferenceSpreadPlugin } from "./type-inference/spread.js";
import { TypeInferenceEnumDeclarationPlugin } from "./type-inference/enum.js";
import { TypeInferenceExpressionStatementWalkerPlugin } from "./type-inference/expression-statement.js";
import { isRuntimeSource } from '../../../shared/source-root.js';

/** the widened type of a parameter's literal default value, known before any body is inferred */
function constantDefaultType(parameter: { initializer?: { type?: string; value?: unknown } }): PrimitiveType | undefined
{
    if (parameter.initializer?.type !== ExpressionType.ConstantExpression)
        return undefined;
    switch (typeof parameter.initializer.value)
    {
        case 'number': return numberType;
        case 'string': return stringType;
        case 'boolean': return booleanType;
        default: return undefined;
    }
}

// ============================================================================
// Type Inference Analyzer
// ============================================================================

// const operators: Operator<LLVMIRType>[] = [
//     ...numberOperators,
//     ...stringOperators,
//     ...booleanOperators,
//     ...u32Operators,
//     ...i1Operators,
//     ...u8Operators,
//     {
//         operator: '??',
//         type: 'infix',
//         associativity: 'left',
//         parsingModes: ['expressions'],
//         precedence: 5,
//         associative: false,
//         commutative: false,
//         distributive: false,
//         kind: 'function',
//         typeParams: [
//             { name: 'T1' },
//             { name: 'T2' }
//         ],
//         parameters: [{
//             name: 'left',
//             type: { kind: 'typeRef', name: 'T1' },
//             optional: false,
//             rest: false
//         }, {
//             name: 'right',
//             type: { kind: 'typeRef', name: 'T2' },
//             optional: false,
//             rest: false
//         }],
//         returnType: { kind: 'intersection', members: [{ kind: 'typeRef', name: 'T1' }, { kind: 'typeRef', name: 'T2' }] },
//         replace(_context, left: Located & ExpressionLite, right: Located & ExpressionLite): Located & ExpressionLite
//         {
//             return {
//                 type: ExpressionType.TernaryExpression,
//                 operator: '?:',
//                 first: left,
//                 second: left,
//                 third: right,
//                 loc: { start: left.loc.start, end: right.loc.end }
//             } as Located & TernaryExpression<Located & ExpressionLite>
//         }
//     },
//     {
//         operator: 'as',
//         type: 'infix',
//         associativity: 'left',
//         parsingModes: ['expressions'],
//         precedence: 5,
//         kind: 'function',
//         associative: false,
//         commutative: false,
//         distributive: false,
//         typeParams: [
//             { name: 'TIn' },
//         ],
//         parameters: [
//             {
//                 name: 'operand',
//                 type: {
//                     kind: 'typeRef',
//                     name: 'TIn',
//                 },
//                 optional: false,
//                 rest: false,
//             },
//             {
//                 name: 'type',
//                 type: MandatoryType,
//                 optional: false,
//                 rest: false
//             }
//         ],
//         returnType: {
//             kind: 'conditional',
//             checkType: { kind: 'typeRef', name: 'TIn' },
//             extendsType: undefinedType,
//             trueType: neverType,
//             falseType: { kind: 'typeRef', name: 'TIn' }
//         }
//     },
//     {
//         operator: '===',
//         type: 'infix',
//         associativity: 'left',
//         parsingModes: ['expressions'],
//         precedence: 45,
//         parameters: [{
//             name: 'left',
//             type: undefinedType,
//             optional: false,
//             rest: false
//         }, {
//             name: 'right',
//             type: { kind: 'typeRef', name: 'T' },
//             optional: false,
//             rest: false
//         }],
//         typeParams: [{ name: 'T' }],
//         commutative: true,
//         associative: true,
//         distributive: false,
//         kind: 'function',
//         returnType: { kind: 'conditional', checkType: { kind: 'typeRef', name: 'T' }, extendsType: undefinedType, falseType: { kind: 'typeRef', name: 'T' }, trueType: undefinedType },
//     },
//     {
//         operator: '!==',
//         type: 'infix',
//         associativity: 'left',
//         parsingModes: ['expressions'],
//         precedence: 45,
//         parameters: [{
//             name: 'left',
//             type: undefinedType,
//             optional: false,
//             rest: false
//         }, {
//             name: 'right',
//             type: { kind: 'typeRef', name: 'T' },
//             optional: false,
//             rest: false
//         }],
//         typeParams: [{ name: 'T' }],
//         commutative: true,
//         associative: true,
//         distributive: false,
//         kind: 'function',
//         returnType: { kind: 'conditional', checkType: { kind: 'typeRef', name: 'T' }, extendsType: undefinedType, trueType: { kind: 'typeRef', name: 'T' }, falseType: undefinedType },
//     }];


/**
 * Infers types for expressions, especially function calls.
 * Assigns LLVM return types to call expressions when possible.
 * Persists inferred types using context.setType so codegen can query types.
 */
/** the context of the `inferType` phase (a subclass, not an `Object.assign` on a base: the natively compiled dialect has neither prototype calls nor mixins) */
class InferenceSemanticContext<TNative> extends SemanticContext<'inferType', TNative>
{
    readonly modules: Map<string, PipelineRunResult<CompiledModuleInfo<TNative>>>;
    readonly operators: OperatorRegistry<TNative>;
    private readonly compilationOptions: CompilationOptions<TNative>;

    constructor(phase: 'inferType', scopes: ScopeInit<TNative>, executedPhases: { [key in PhaseName]?: PipelineContext<key> }, compilationOptions: CompilationOptions<TNative>)
    {
        super(phase, scopes, executedPhases);
        this.compilationOptions = compilationOptions;
        this.modules = compilationOptions.compiledModules ?? new Map<string, PipelineRunResult<CompiledModuleInfo<TNative>>>();
        this.operators = compilationOptions.operators!;
    }

    findOverloadOf(loc: Located, funcs: FunctionType<TNative>[], args: ExpressionLite[])
    {
        const semantic = this as unknown as TypeInferenceContext<TNative>;
        try
        {
            activateNamedTypes(semantic as unknown as TypeInferenceContext<any>);
            const argumentTypes: Type<TNative>[] = [];
            for (const argument of args)
                argumentTypes.push(semantic.getType(argument)!);
            return findOverloadFor(funcs, argumentTypes);
        }
        catch (e)
        {
            if (e instanceof Error)
            {
                e.message = 'Failed to find overload at ' + (loc.loc ? formatPosition(loc.loc.start, true) : `<synthesized ${(loc as { operator?: string }).operator ?? ''} expression>`) + '\n' + e.message;
                throw e;
            }
            throw new Error('Failed to find overload at ' + (loc.loc ? formatPosition(loc.loc.start, true) : `<synthesized ${(loc as { operator?: string }).operator ?? ''} expression>`) + '\n' + e, { cause: e });
        }
    }
    findOverload(loc: Located, funcs: FunctionType<TNative>[], ...args: ExpressionLite[])
    {
        const semantic = this as unknown as TypeInferenceContext<TNative>;
        try
        {
            // another module's inference may have run since this context was created: names resolve in THIS module's scope
            activateNamedTypes(semantic as unknown as TypeInferenceContext<any>);
            return findOverload(funcs, ...args.map(a => semantic.getType(a)!));
        }
        catch (e)
        {
            if (e instanceof Error)
            {
                e.message = 'Failed to find overload at ' + (loc.loc ? formatPosition(loc.loc.start, true) : `<synthesized ${(loc as { operator?: string }).operator ?? ''} expression>`) + '\n' + e.message;
                throw e;
            }
            throw new Error('Failed to find overload at ' + (loc.loc ? formatPosition(loc.loc.start, true) : `<synthesized ${(loc as { operator?: string }).operator ?? ''} expression>`) + '\n' + e, { cause: e });
        }
    }
    registerVariable(variable: Omit<VariableInfo<TNative>, 'lifetime' | 'ownership' | 'borrowCount' | 'mutableBorrowed'>): void
    {
        super.registerVariable(variable);
        if (variable.exported)
        {
            const selfModule = this.modules.get(this.compilationOptions.source);
            if (!selfModule?.success && selfModule?.diagnostics.some(d => d.level === 'error'))
            {
                this.reportUnrecoverableError(`self (${this.compilationOptions.source}) is not a defined module`);
            }
            else
            {
                const publicNames = selfModule!.output!.publicNames?.get(variable.name as string);
                if (publicNames)
                    for (const publicName of publicNames)
                        selfModule!.output!.exports[publicName] = variable.type;
                else
                    selfModule!.output!.exports[variable.name] = variable.type;
            }
        }
    }
    resolveGenericOf<TType1 extends Type<TNative>>(func: TType1, args: ExpressionLite[] | Type<TNative>[]): TType1
    {
        // (no call spread in the natively compiled dialect: up to three arguments)
        if (args.length === 0)
            return this.resolveGeneric(func);
        if (args.length === 1)
            return this.resolveGeneric(func, args[0] as never);
        if (args.length === 2)
            return this.resolveGeneric(func, args[0] as never, args[1] as never);
        return this.resolveGeneric(func, args[0] as never, args[1] as never, args[2] as never);
    }

    resolveGeneric<TType1 extends Type<TNative>>(func: TType1, ...args: ExpressionLite[] | Type<TNative>[]): TType1
    {
        const semantic = this as unknown as TypeInferenceContext<TNative>;
        switch (func.kind)
        {
            case "function":
                return specializeFunction(func, args.map(a => 'kind' in a ? a : semantic.getType(a)!)) as TType1;
            case "generic":
                // a generic alias applied to its arguments (`Record<string, V>`)
                if (func.base && args.length)
                {
                    // a named argument (`Extract<Alias, ..>`) is replaced by what it stands for, so a conditional can be evaluated on it
                    const resolveArgument = (argument: Type<TNative> | undefined): Type<TNative> | undefined =>
                        argument?.kind === 'typeRef' && !argument.base ? (resolveDeclared(semantic as never, argument as never) as Type<TNative> | undefined) ?? argument : argument;
                    return substituteTypeParams(func.base, new Map(func.typeParams.map((param, i) => [(param as TypeParam<TNative>).name, resolveArgument(args[i] as Type<TNative> | undefined) ?? ({ kind: 'primitive', name: 'any' } as Type<TNative>)] as const))) as TType1;
                }
                return func;
            case "typeRef":
                if (func.base?.kind === 'generic')
                {
                    return substituteTypeParams(func.base, new Map(func.base.typeParams.map((a, i) => [(a as TypeParam<TNative>).name, args[i] as Type<TNative>] as const))) as TType1;
                }
                if (func.base?.kind === 'class')
                {
                    if (args?.length && func.typeArgs?.length)
                        throw new Error(`Conflicting args ${JSON.stringify(args)} with typeArgs ${JSON.stringify(func.typeArgs)}`);
                    if (args?.length === 0)
                        return specializeClass(func.base, func.typeArgs!) as TType1;
                    else
                        return specializeClass(func.base, args as Type<TNative>[]) as TType1;
                }
                // a generic interface whose declaration the reference already carries (`PipelineRunResult<X>`)
                if (func.base?.kind === 'object' && func.name && args.length)
                {
                    const params = lookupTypeAliasParams(func.name);
                    if (params?.length)
                    {
                        const env = new Map<string, Type<TNative>>();
                        params.forEach((param, i) => { if (args[i]) bindAliasParam(env, param, args[i] as Type<TNative>); });
                        return substituteTypeParams(func.base, env) as TType1;
                    }
                }
                // a generic class named inside its own declaration (`Box<T>` in `Box`): bind it to this use's arguments
                if (!func.base && func.name)
                {
                    // a name this module does not import (an interface reached through another module's signature) is read from the module that declares it
                    const named = semantic.lookupVariable(func.name)?.type ?? (lookupTypeAliasParams(func.name)?.length ? declareFromAnyModule(semantic as never, func.name) : undefined);
                    const typeArgs = args.length ? args as Type<TNative>[] : func.typeArgs;
                    if (named?.kind === 'class' && named.typeParams?.length && typeArgs?.length)
                        return specializeClass(named, typeArgs) as TType1;
                    // a generic alias applied to its arguments (`MatchingOperator<K, O>` = `{ operators: O[] }`), the alias declared in another module
                    if (named?.kind === 'generic' && named.base && typeArgs?.length)
                        return substituteTypeParams(named.base, new Map(named.typeParams.map((param, i) => [(param as TypeParam<TNative>).name, (typeArgs[i] ?? (param as TypeParam<TNative>).default ?? ({ kind: 'primitive', name: 'any' } as Type<TNative>)) as Type<TNative>] as const))) as TType1;
                    // a generic interface applied to its arguments (`PipelineRunResult<X>`)
                    const interfaceParams = lookupTypeAliasParams(func.name);
                    const declared = named?.kind === 'object' ? named : resolveDeclared(semantic as never, func as never) as Type<TNative> | undefined;
                    // (or an alias of an intersection of object types, `type Support<P> = { [k in P]: .. } & { precedence?: number }`, or of a union)
                    if ((declared?.kind === 'object' || declared?.kind === 'intersection' || declared?.kind === 'union') && interfaceParams?.length && typeArgs?.length)
                    {
                        const env = new Map<string, Type<TNative>>();
                        interfaceParams.forEach((param, i) => { if (typeArgs[i]) bindAliasParam(env, param, typeArgs[i]!); });
                        return substituteTypeParams(declared, env) as TType1;
                    }
                }
                return func;
            case "class":
                if (func.kind == 'class' && func.typeParams?.length)
                    return specializeClass(func, args as Type<TNative>[]) as TType1;
                return func;
            case "native":
            case "literal":
                return func;
            case "enum":
            case "conditional":
            case "infer":
            case "narrow":
            case "predicate":
            case "generic":
            case "intersection":
            case "object":
            case "primitive":
            case "tuple":
            case "typeParam":
            case "union":
                break;
        }

        return func;
        // if (func.kind !== 'function')
        // {
        //     if (func.kind == 'class' && func.typeParams?.length)
        //     {
        //         return specializeClass(func, args as Type<LLVMIRType>[]) as TType1;
        //     }
        //     return func;
        // }
        // if (!func.typeParams?.length)
        //     return func;
        // // const env = new Map<string, Type<LLVMIRType>>();
        // const typeParams = func.typeParams.map(type =>
        // {
        //     const easyParam = args.find((a, i) =>
        //     {
        //         if (func.parameters[i]?.type.kind === 'typeRef' && func.parameters[i]?.type.name === type.name && !func.parameters[i]?.type.modulePath)
        //             return true;
        //         return false;
        //     });

        //     if (easyParam)
        //     {
        //         const easyParamType = 'type' in easyParam ? semantic.getType(easyParam) : easyParam;
        //         if (easyParamType)
        //             return easyParamType;
        //     }
        //     return undefined;
        // });
        // return specializeFunction(func, typeParams) as TType1;
    }
}

/**
 * `export { f }` makes the module's own `f` as visible as `export function f` would: its symbol keeps
 * external linkage and it is one of the module's exports. Returns the names each local declaration is
 * exported under, for those that are renamed (`f as g`, `export default f`): their symbol stays `f`.
 */
function markListedExports(statements: readonly unknown[]): Map<string, Set<string>>
{
    type Declaration = { statementKind?: string; type?: string; name?: unknown; exported?: boolean };
    type Statement = Declaration & { declaration?: Declaration; expression?: Declaration; exports?: { name: string; alias?: string | undefined }[] };
    const listed = new Map<string, Set<string>>();
    for (const statement of statements as Statement[])
        if (statement.statementKind === 'export-declaration' && statement.declaration?.statementKind !== 'import-declaration')
            for (const specifier of statement.exports ?? [])
            {
                let publicNames = listed.get(specifier.name);
                if (!publicNames)
                    listed.set(specifier.name, publicNames = new Set());
                publicNames.add(specifier.alias ?? specifier.name);
            }
    // (by the name the declaration has now: a function renamed for the link is `<module>_f`)
    const publicNames = new Map<string, Set<string>>();
    if (listed.size === 0)
        return publicNames;
    for (const statement of statements as Statement[])
    {
        const names = listed.get(sourceNameOf(statement) ?? '');
        if (!names)
            continue;
        const own = declaredName(statement)!;
        // `export function f` listed under another name too keeps its own (`export default function f` has none)
        const wrapsDeclaration = statement.statementKind === 'export-declaration' && !!statement.declaration;
        // one listed or declared under its own name is also asked for by the name it has now
        if (wrapsDeclaration && !statement.exports?.length || names.has(sourceNameOf(statement)!))
            names.add(own);
        publicNames.set(own, names);
        if (wrapsDeclaration)
            continue;
        // a plain `function f() {}` statement is parsed as an expression statement holding the declaration
        const declaration = statement.statementKind === 'expression' && statement.expression?.type === 'function-declaration' ? statement.expression : statement;
        if (declaration.type === 'function-declaration' || declaration.statementKind === 'variable-declaration')
            declaration.exported = true;
    }
    return publicNames;
}

/** the binding of an imported name */
function importedBinding(name: string, exportName: string, resolvedPath: string, exports: Record<PropertyKey, Type<any>> | undefined)
{
    return {
        isExternal: true,
        name,
        mutable: false,
        exported: false,
        // an exported value of a plain type (`export const n: number`) is usable as is; everything else stays a lazy reference
        type: (['primitive', 'union', 'literal'] as string[]).includes(exports?.[exportName]?.kind ?? '')
            ? exports![exportName]!
            : { kind: 'typeRef' as const, modulePath: resolvedPath, name: exportName, typeArgs: [] },
    };
}

/** how the templates of imported modules are read, and how what their clones need is imported */
function templateHost(options: CompilationOptions<any>, context: TypeInferenceContext<any>): TemplateHost
{
    const resolve = (fromPath: string, specifier: string): string => resolveImportPath(specifier, path.dirname(fromPath));
    return {
        load(fromPath, specifier)
        {
            const target = resolve(fromPath, specifier);
            // only files declare templates, and parsing one is enough to read them
            const loaded = fs.existsSync(target) ? ModuleScheduler.of(options).advance(target, 'parse', options).output : undefined;
            return loaded && { path: target, program: loaded.program as { statements?: unknown[] } };
        },
        link(specifier, imported)
        {
            // like an import written in the module: compiled, linked with it and bound in its scope
            const target = resolve(options.source!, specifier);
            // (a module of an import cycle may have no list of imports yet: the name is bound all the same)
            const imports = options.compiledModules?.get(options.source!)?.output?.imports;
            if (imports)
            {
                const known = imports[specifier] ??= { importPath: specifier, resolvedPath: target, imports: [], position: { line: 0, column: 0, offset: 0 } };
                known.imports.push({ ...imported } as ImportSpecifier);
            }
            const module = ModuleScheduler.of(options).advance(target, 'last', options);
            context.modules.set(target, module);
            const local = imported.alias ?? imported.name;
            context.scopeStack[0]!.variables.set(local, importedBinding(local, imported.name, target, module.output?.exports) as never);
        },
    };
}

/** puts the class of each rewritten generator before the top-level statement its function is written in */
function declareGeneratorClasses(program: { statements?: unknown[] }, context: TypeInferenceContext<any> & { generatorClasses?: unknown[] }): void
{
    const statements = program.statements;
    for (const declaration of context.generatorClasses ?? [])
    {
        const at = (declaration as { generatorAt: number }).generatorAt;
        // (imports stay first; some are added by the compiler, with positions of their own)
        const index = statements!.findIndex(statement => (statement as { statementKind?: string }).statementKind !== 'import-declaration'
            && ((statement as { loc?: { end?: { offset?: number } } }).loc?.end?.offset ?? 0) > at);
        statements!.splice(index < 0 ? statements!.length : index, 0, declaration);
        // typed inside its function: the module declares it
        const binding = (declaration as { generatorBinding?: any }).generatorBinding;
        if (binding && !context.lookupVariable(binding.name))
            context.registerVariable(binding);
    }
    context.generatorClasses = [];
}

export class TypeInferenceAnalyzer<TNative>
    extends PhaseHolder<TNative,
        'inferType',
        TypeInferenceContext<TNative>, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<TNative>>
// implements SemanticAnalyzer<'inferType', LLVMIRType, TypeInferenceContext<Type>, TypeInferenceAnalyzer>
{
    constructor()
    {
        super('inferType')
    }

    readonly phaseRoot = 'inferType';

    createContext(context: PipelineContext<any>, loader: ExtensionLoader<TNative>, options: CompilationOptions<TNative>): TypeInferenceContext<TNative>
    {
        const result = new InferenceSemanticContext<TNative>(this.phaseRoot, {
            currentScope: {
                variables: new Map(),
                types: new Map(),
                facts: []
            }
            , scopeStack: [], scopeMap: new Map()
        }, context.executedPhases, options);

        activateNamedTypes(result as unknown as TypeInferenceContext<any>);
        return result as unknown as TypeInferenceContext<TNative>;
    }

    firstTimeInitialize(loader: ExtensionLoader<TNative>): void
    {
        super.firstTimeInitialize(loader);
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceVariableDeclarationWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceFunctionDeclarationWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceBlockStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceReturnStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceCallExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceBinaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceUnaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceTernaryExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceYieldStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceAssignmentExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceHeldReferenceWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceSpreadPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceMemberExpressionWalkerPlugin() as any);
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceConstantExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceClassDeclarationPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceEnumDeclarationPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceInterfaceDeclarationPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceTypeAliasDeclarationPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceTryStatementPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceParameterExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceLambdaExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceNewExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceInstantiateExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceForStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceIfStatementWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceSwitchStatementPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceTypeExpressionWalkerPlugin());
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceOperatorWalkerPlugin())
        this.pluginOverrideRegistry.registerPlugin(new TypeInferenceExpressionStatementWalkerPlugin());
        // TypeInferenceBinaryExpressionWalkerPlugin.operators.push(
        //     ...operators.filter(f => f.parameters.length === 2),
        //     ...operators.filter(f => f.type === 'infix' && f.commutative && f.parameters.length === 2 && f.parameters[0]!.type != f.parameters[1]!.type).map(o => ({ ...o, parameters: [o.parameters[1]!, o.parameters[0]!] })),
        // );
        // TypeInferenceUnaryExpressionWalkerPlugin.operators.push(
        //     ...operators.filter(f => f.parameters.length === 1),
        // );

        setLookupCastOperators(<K>(source: Type<K>) =>
        {
            return loader.options.operators?.getAllForSymbol('<>').filter(x => x.type === 'implicit') as unknown as ImplicitOperator<K, ExpressionLite>[];
        })
    }

    readonly priority = 10; // Run early, before ownership analysis

    can_inferType(node: LocatedASTNode): node is Located & Program
    {
        return 'statementKind' in node && node.statementKind === 'program';
    }

    inferType(node: LocatedASTNode, context: TypeInferenceContext<TNative>, composer: any, previous?: Located & ExpressionLite | undefined): PipelineRunResult<LocatedASTNode>
    {
        if ('statementKind' in node && node.statementKind === 'program')
        {
            return this.analyzeProgram(node as Located & Program, context);
        }
        // read before walking: the walk of a cast sets the one of this walk
        const castType = (node as { castType?: Type<TNative> }).castType;
        const result = super.walk(node, context, composer, previous);
        if (castType && result.success)
        {
            const walked = (result.output ?? node) as LocatedASTNode & { castType?: Type<TNative> };
            walked.castType = castType;
            context.setType(walked as never, castType);
        }
        return result;
    }

    // private errors: AnalysisError[] = [];
    // private warnings: AnalysisWarning[] = [];


    // private reset(): void
    // {
    //     this.errors = [];
    //     this.warnings = [];
    // }

    analyzeProgram(program: Located & Program, context: TypeInferenceContext<TNative>): PipelineRunResult<LocatedASTNode>
    {
        // this.reset();

        // const ctx = context as { scopeStack?: unknown[] };

        // const enterScope = !ctx.scopeStack?.length;
        // if (enterScope)
        // {
        // (the runtime's own modules are native code, where a missing number is NaN)
        const source = (context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName;
        if (!(source && isRuntimeSource(source)))
            boxOptionalDeclarations(program);
        context.enterScope(program);
        for (const type of Object.entries(BuiltInTypes))
        {
            context.registerVariable({
                name: type[0],
                exported: false,
                mutable: false,
                type: type[1] as Type<TNative>
            });
        }
        // }

        for (const items of (context.executedPhases.resolveImport as ImportResolverContext<Type<TNative>>).discoveredImports!)
        {
            // `import * as ns from m` / `import ns from m` (m has no export `ns`): every export becomes an aliased
            // named import `ns.name`, and `ns.name` uses are rewritten to it (see `namespaceMember`)
            const moduleExports = context.modules.get(items.resolvedPath)?.output?.exports;
            // `import f from m` binds the `default` export of `m`, whatever `f` is called
            if (moduleExports && moduleExports['default'] !== undefined && items.imports.some(item => item.default))
            {
                const named = (imports: readonly ImportSpecifier[]): ImportSpecifier[] =>
                    imports.map(item => item.default && item.name !== 'default' ? { ...item, name: 'default', alias: item.alias ?? item.name } : item);
                for (const statement of program.statements ?? [])
                {
                    const declaration = statement as unknown as { statementKind?: string; from?: string; imports: readonly ImportSpecifier[] };
                    if (declaration.statementKind === 'import-declaration' && declaration.from === items.importPath)
                        declaration.imports = named(declaration.imports);
                }
                (items as { imports: ImportSpecifier[] }).imports = named(items.imports);
            }
            if (moduleExports && items.imports.some(item => item.name === '*' || item.default && moduleExports[item.name] === undefined))
            {
                const isNamespace = (item: ImportSpecifier): boolean => item.name === '*' || !!item.default && moduleExports[item.name] === undefined;
                const expandAll = (imports: readonly ImportSpecifier[]): ImportSpecifier[] =>
                {
                    const expanded: ImportSpecifier[] = [];
                    for (const item of imports)
                    {
                        if (!isNamespace(item))
                        {
                            expanded.push(item);
                            continue;
                        }
                        const local = item.alias ?? item.name;
                        for (const exportName of Object.keys(moduleExports))
                            expanded.push({ name: exportName, alias: `${local}.${exportName}`, typeOnly: item.typeOnly });
                        context.registerVariable({ name: local, exported: false, mutable: false, isExternal: true, isNamespace: true, type: anyType } as any);
                    }
                    return expanded;
                };
                // one module can be imported by several statements: each is expanded on its own
                const merged: ImportSpecifier[] = [];
                for (const statement of program.statements ?? [])
                {
                    const declaration = statement as unknown as { statementKind?: string; from?: string; imports: readonly ImportSpecifier[] };
                    if (declaration.statementKind !== 'import-declaration' || declaration.from !== items.importPath)
                        continue;
                    declaration.imports = expandAll(declaration.imports);
                    merged.push(...declaration.imports);
                }
                (items as { imports: ImportSpecifier[] }).imports = merged;
            }
            for (const item of items.imports)
                context.registerVariable(importedBinding(item.alias ?? item.name, item.name, items.resolvedPath, moduleExports) as never);
        }

        // before anything is registered or emitted: `export { f }` exports the declaration of `f`
        const publicNames = markListedExports(program.statements ?? []);
        const ownModule = context.modules.get((context.executedPhases.resolveImport as ImportResolverContext<Type<TNative>>).options.source!);
        if (ownModule?.output)
            ownModule.output.publicNames = publicNames;

        // Hoist top-level function declarations so they can be called from anywhere in the module
        // (before their definition, and recursively).
        for (const statement of program.statements ?? [])
        {
            const wrapper = statement as unknown as { statementKind?: string; declaration?: unknown; expression?: unknown };
            // a plain `function f() {}` statement is parsed as an expression statement holding the declaration
            const declaration = (wrapper.statementKind === 'export-declaration' && wrapper.declaration ? wrapper.declaration
                : wrapper.statementKind === 'expression' && (wrapper.expression as { type?: string } | undefined)?.type === 'function-declaration' ? wrapper.expression
                    : statement) as unknown as { type?: string; name?: string; parameters?: { declaredType?: Type<TNative>; initializer?: { type?: string; value?: unknown } }[]; returnType?: Type<TNative>; exported?: boolean; generic?: TypeParam<TNative>[] };
            if (declaration.type !== 'function-declaration' || typeof declaration.name !== 'string' || context.lookupVariable(declaration.name))
                continue;
            const signature = {
                kind: 'function',
                // an unannotated `level = 0` takes the type of its default, as the definition will: a caller that sees `unknown` boxes the argument
                parameters: (declaration.parameters ?? []).map(parameter => ({ ...(parameter as object), type: parameter.declaredType ?? constantDefaultType(parameter) ?? unknownType })) as never,
                returnType: declaration.returnType ?? voidType,
                ...(declaration.generic?.length ? { typeParams: declaration.generic } : {}),
            } as Type<TNative>;
            // the declaration completes this very object once its parameters are typed (see the function declaration walker)
            (declaration as { hoistedSignature?: Type<TNative> }).hoistedSignature = signature;
            context.registerVariable({
                name: declaration.name,
                exported: !!declaration.exported || wrapper.statementKind === 'export-declaration',
                mutable: false,
                type: signature,
            });
        }

        // and `const f = (x: A): R => ..`, whose written-out signature is all a function above it needs to call it (as inside
        // a function body: function-declaration.ts)
        for (const statement of program.statements ?? [])
        {
            const wrapper = statement as unknown as { statementKind?: string; declaration?: unknown };
            const declaration = (wrapper.statementKind === 'export-declaration' && wrapper.declaration ? wrapper.declaration : statement) as unknown as { statementKind?: string; name?: unknown; mutable?: boolean; initializer?: { type?: string; parameters?: { declaredType?: Type<TNative> }[]; returnType?: Type<TNative> } };
            const arrow = declaration.initializer;
            if (declaration.statementKind !== 'variable-declaration' || typeof declaration.name !== 'string' || arrow?.type !== 'function-declaration' || !arrow.returnType
                || !arrow.parameters?.every(parameter => parameter.declaredType) || context.lookupVariable(declaration.name))
                continue;
            context.registerVariable({
                name: declaration.name,
                exported: wrapper.statementKind === 'export-declaration',
                mutable: !!declaration.mutable,
                type: { kind: 'function', parameters: arrow.parameters.map(parameter => ({ ...(parameter as object), type: parameter.declaredType! })) as never, returnType: arrow.returnType } as Type<TNative>,
            });
        }

        // an interface can be named by code that comes before it (`function f(x: Later)`): declare interfaces first (they emit nothing)
        const isInterface = (statement: unknown): boolean =>
        {
            const wrapper = statement as { statementKind?: string; declaration?: { statementKind?: string } };
            return wrapper.statementKind === 'interface-declaration' || wrapper.statementKind === 'export-declaration' && wrapper.declaration?.statementKind === 'interface-declaration';
        };
        const statements = program.statements as unknown as unknown[];
        if (statements?.some(isInterface))
            statements.splice(0, statements.length, ...statements.filter(isInterface), ...statements.filter(statement => !isInterface(statement)));
        const options = (context.executedPhases.resolveImport as ImportResolverContext<any> | undefined)?.options;
        const monomorphizer = monomorphizeNativeGenerics(program as { statements?: unknown[] }, options?.source ?? '', options && templateHost(options, context));
        const pending: string[] = monomorphizer.errors;
        for (const error of pending)
            context.reportRecoverableError(error, program.loc!);
        pending.length = 0;
        // the generic functions to specialize are called through their hoisted binding
        const templates: Map<string, unknown> = monomorphizer.functionTemplates;
        for (const name of templates.keys())
        {
            const hoisted = context.lookupVariable(name);
            if (hoisted)
                hoisted.type = { ...hoisted.type, monomorphicTemplate: name } as unknown as Type<TNative>;
        }
        (context as { pendingTopLevel?: unknown }).pendingTopLevel = collectPendingDeclarations(program, true);
        // the module being inferred: a declaration that comes later in the file (an alias before the interfaces it names) is built from it on demand
        (context as { moduleProgram?: unknown }).moduleProgram = program;
        const result = super.walk(program, context, this);
        monomorphizer.commit(program as { statements?: unknown[] });
        declareGeneratorClasses(program as { statements?: unknown[] }, context as unknown as TypeInferenceContext<any> & { generatorClasses?: unknown[] });

        // if (enterScope)
        context.exitScope(program);

        return result;
    }

    // public resolveNumericType(
    //     leftType?: Type,
    //     rightType?: Type
    // ): Type | undefined
    // {
    //     const left = leftType?.kind;
    //     const right = rightType?.kind;
    //     const kinds = [left, right].filter(Boolean) as string[];

    //     if (kinds.includes('double')) return f64Type;
    //     if (kinds.includes('float')) return f32Type;
    //     if (kinds.includes('i64')) return i64Type;
    //     if (kinds.includes('i32')) return i32Type;
    //     return undefined;
    // }

    // protected isComparisonOperator(operator: string): boolean
    // {
    //     return ['==', '!=', '<', '<=', '>', '>='].includes(operator);
    // }

    // protected isLogicalOperator(operator: string): boolean
    // {
    //     return ['&&', '||'].includes(operator);
    // }

    public getFunctionName(method: unknown): string | undefined
    {
        if (typeof method === 'string')
        {
            return method;
        }

        if (method && typeof method === 'object')
        {
            if ('name' in method)
            {
                return (method as IdentifierExpression).name;
            }
            if ('value' in method)
            {
                return String((method).value);
            }
        }

        return undefined;
    }
}