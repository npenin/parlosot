import { contextualizeObjectLiteral } from './_implicit-casts.js';
import type { CompilationOptions } from '../../../types.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { resolveIndexedAccess } from './interface.js';
import { expandFunctionAlias } from './call.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';

import { type TypeExpression } from '../../../../parser/types.js';
import type { FunctionDeclaration, Statement } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { generatorName, yieldedType } from './generator.js';
import { generatorClass, GeneratorLoweringError, lowerGenerator } from '../../../llvm/generator-lowering.js';
import { inferList } from './_later-in-list.js';
import { wasInferredEarly, type PendingDeclarations } from './_pending.js';
import { typesEqual } from './_type-match.js';
import { decideInScope } from './_inferred-constraints.js';
import { anyType, enclosingClassVariable, numberType, undefinedType, unknownType, voidType, type Type } from './_types.js';
import { isJavaScriptModule } from './_javascript.js';
import { unwrittenType } from './_unwritten-parameter.js';
import { resolveTypeQuery } from './member.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';

export class TypeInferenceFunctionDeclarationWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & FunctionDeclaration<any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & FunctionDeclaration<any>
        {
            return 'type' in expression && expression.type === 'function-declaration';
        }
        ,
        function (
            statement: Located & FunctionDeclaration<Type<any>>,
            context,
            walker: TypeInferenceAnalyzer<any>
        )
        {
            // (inferred on demand by a call above it: _pending.ts)
            if (wasInferredEarly(context as never, statement))
                return context;
            const pendingFunctions = (context as PendingDeclarations).pendingFunctions;
            if (typeof statement.name === 'string' && pendingFunctions?.get(statement.name) === (statement as LocatedASTNode))
                pendingFunctions.delete(statement.name);
            const generic = (statement as { generic?: { name?: unknown; constraint?: unknown }[] }).generic;
            // (the parameters of a method are decided with those of its class)
            if (!(statement as { genericOwnerIsClass?: boolean }).genericOwnerIsClass)
                decideInScope(statement, context);
            // `function f(): Color` with `enum Color`: the enum itself, also in the signature calls read (the scopes that resolve the name are gone when the backend lowers it)
            if (statement.returnType?.kind === 'typeRef' && statement.returnType.name && !statement.returnType.base && !statement.returnType.modulePath)
            {
                const declared = context.lookupVariable(statement.returnType.name)?.type;
                if (declared?.kind === 'enum')
                {
                    statement.returnType = declared;
                    const hoistedFunction = typeof statement.name === 'string' ? context.lookupVariable(statement.name) : undefined;
                    if (hoistedFunction?.type.kind === 'function')
                        hoistedFunction.type = { ...hoistedFunction.type, returnType: declared };
                }
            }
            if (!context.functionStack)
                context.functionStack = [];
            const functionStack = context.functionStack;
            if (statement.isGenerator && statement.isAsync)
                return context.reportRecoverableError("'async function*' is not supported yet", statement.loc) as never;
            // a method or a function inside another has a class name of its own (see `generatorName`)
            const isNested = !!statement.isGenerator && (functionStack.length > 0 || 'static' in statement);
            const yields: Type<any>[] = [];
            const declaredReturn = statement.returnType;
            let returned: Type<any>[] = [];
            // a generator's `return` is not the value of a call: the call gives the generator
            functionStack.push({ name: statement.name, modifiers: { isAsync: statement.isAsync }, returnTypes: [statement.isGenerator || statement.isAsync ? undefined : statement.returnType], ...(statement.isGenerator ? { isGenerator: true, yields } : {}) });

            // if (statement.returnType?.internalType)
            // {
            //     context.functionReturnTypes.set(statement.name, statement.returnType.internalType);
            // }

            context.enterScope(statement);
            try
            {
                // a generic method's clone (a free function) still sees the class it comes from
                const enclosingClass = (statement as { enclosingClass?: unknown }).enclosingClass;
                if (typeof enclosingClass === 'string')
                    context.registerVariable({ name: enclosingClassVariable, type: { kind: 'typeRef', name: enclosingClass, typeArgs: [] } as Type<any>, mutable: false, exported: false });
                // `function () { this.x }`, `{ f() { this.x } }`: the receiver is an implicit first value of the call. `this` is the object
                // literal the function is a member of (its type is filled in once the literal is inferred), else `any`
                const thisType = thisTypeOf(statement, context);
                if (thisType)
                {
                    (statement as { thisType?: Type<any> }).thisType = thisType;
                    context.registerVariable({ name: 'this', type: thisType, mutable: false, exported: false });
                    // the signature calls and function values read says the function takes the receiver
                    const hoisted = (statement as { hoistedSignature?: Type<any> }).hoistedSignature;
                    if (hoisted)
                        Object.assign(hoisted, { usesThis: true, anyThis: thisType === anyType });
                    const bound = typeof statement.name === 'string' ? context.lookupVariable(statement.name)?.type : undefined;
                    if (bound?.kind === 'function')
                        Object.assign(bound, { usesThis: true, anyThis: thisType === anyType });
                }
                for (const param of statement.parameters ?? [])
                {
                    if (param?.name)
                    {
                        // an unannotated lambda parameter whose callee is not known (`xs.map(p => ..)` on an `any`) is `any`
                        let paramType = param.declaredType ?? (typeof statement.name === 'string' && statement.name.startsWith('anonymous<') ? unwrittenType(param) : undefined);
                        // `(tokens: Ctx['tokens'])`: the declared type of that property
                        if (paramType?.kind === 'typeRef' && (paramType as { indexedAccess?: unknown }).indexedAccess)
                        {
                            const target = resolveIndexedAccess(context as never, paramType);
                            if (target)
                            {
                                paramType = target;
                                (param as { declaredType?: Type<any> }).declaredType = target;
                            }
                        }
                        // `(prop: typeof node.items[number])`
                        const queried = resolveTypeQuery(paramType, context);
                        if (queried)
                        {
                            paramType = queried;
                            (param as { declaredType?: Type<any> }).declaredType = queried;
                        }
                        // `(s: Color)` with `enum Color`: the enum itself (the scopes that resolve the name are gone when the backend lowers the parameter)
                        if (paramType?.kind === 'typeRef' && paramType.name && !paramType.base && !paramType.modulePath)
                        {
                            const declared = context.lookupVariable(paramType.name)?.type;
                            if (declared?.kind === 'enum')
                            {
                                paramType = declared;
                                (param as { declaredType?: Type<any> }).declaredType = declared;
                            }
                        }
                        // `(hook: Hook)` with `type Hook = (x) => y`: the parameter is the function type itself (emit calls it through that signature)
                        if (paramType?.kind === 'typeRef' && paramType.name && !paramType.base)
                        {
                            const expanded = expandFunctionAlias(context as never, { name: paramType.name, typeArgs: paramType.typeArgs ?? [] });
                            if (expanded)
                            {
                                paramType = expanded;
                                (param as { declaredType?: Type<any> }).declaredType = expanded;
                            }
                        }
                        // `function f(depth = 0)`: the parameter takes the (widened) type of its default value
                        if (!paramType && param.initializer)
                        {
                            const initialized = walker.inferType(param.initializer as unknown as LocatedASTNode, context, walker);
                            augmentResults(context, initialized);
                            if (initialized.output && initialized.output !== (param.initializer as unknown))
                                (param as { initializer: unknown }).initializer = initialized.output;
                            const initializerType = context.getType(param.initializer as never) as Type<any> | undefined;
                            paramType = initializerType?.kind === 'literal' ? initializerType.parent as Type<any> : initializerType;
                        }
                        // `(seen: Set<string> = new Set())`
                        if (param.initializer && paramType)
                            contextualizeObjectLiteral(param.initializer as never, paramType, context as never);
                        // plain JavaScript: a parameter nothing gives a type to holds any value
                        if (!paramType && isJavaScriptModule(context))
                            paramType = unwrittenType(param);
                        if (typeof param.name !== 'string')
                            return context.reportUnrecoverableError('Destructured parameters are not yet supported')
                        context.registerVariable({
                            name: param.name,
                            // (`x?: number` already says `number | undefined`: _optional-parameters.ts)
                            type: param.optional && !param.initializer && !admitsUndefined(paramType) ? {
                                kind: 'union', members: [paramType!, undefinedType]
                            } : paramType!,
                            mutable: !!param.mutable,
                            exported: false,
                            isParameter: true,
                        });
                        context.setType(param, paramType!);
                        // the emit phase lowers the declared type: an `any` parameter is a tagged box there too
                        if (!param.declaredType && paramType)
                            (param as { declaredType?: Type<any> }).declaredType = paramType;
                    }
                }

                // the hoisted signature of this function: a parameter typed by its default (any expression) is now known. Updated in place,
                // because calls inferred before this declaration hold the same object and the emit phase reads it from there
                const hoistedSignature = (statement as { hoistedSignature?: Type<any> }).hoistedSignature;
                if (hoistedSignature?.kind === 'function')
                    hoistedSignature.parameters.forEach((parameter, index) =>
                    {
                        parameter.type = statement.parameters[index]!.declaredType ?? parameter.type;
                    });

                // `const g = () => h(); const h = (x: A): R => ..`: an arrow with a written-out signature may be called before its declaration
                const hoistable = statement.body ? statement.body.statements : undefined;
                for (let hoistIndex = 0; hoistable && hoistIndex < hoistable.length; hoistIndex++)
                {
                    const stmt = hoistable[hoistIndex]!;
                    const declaration = stmt as unknown as { statementKind?: string; name?: unknown; mutable?: boolean; initializer?: { type?: string; parameters?: { declaredType?: Type<any>; initializer?: unknown }[]; returnType?: Type<any>; hoistedSignature?: Type<any> } };
                    const arrow = declaration.initializer;
                    if (declaration.statementKind === 'variable-declaration' && typeof declaration.name === 'string' && arrow?.type === 'function-declaration' && arrow.returnType && arrow.parameters?.every(parameter => parameter.declaredType || parameter.initializer))
                    {
                        // (a parameter typed by its default is filled in when the declaration is inferred: `hoistedSignature`)
                        const signature = { kind: 'function', parameters: arrow.parameters.map(parameter => ({ ...(parameter as object), type: parameter.declaredType ?? unwrittenType(parameter) })) as never, returnType: arrow.returnType } as Type<any>;
                        arrow.hoistedSignature = signature;
                        context.registerVariable({ name: declaration.name, type: signature, mutable: !!declaration.mutable, exported: false });
                    }
                }
                const bodyStatements = statement.body ? statement.body.statements : undefined;
                inferList(context as never, bodyStatements ?? [], () =>
                {
                    for (let bodyIndex = 0; bodyStatements && bodyIndex < bodyStatements.length; bodyIndex++)
                    {
                        const stmt = bodyStatements[bodyIndex]!;
                        augmentResults(context, walker.inferType(stmt as LocatedASTNode, context, walker));
                    }
                });

                if (statement.isAsync)
                    returned = (functionStack.at(-1)?.returnTypes ?? []).filter((type): type is Type<any> => !!type && !(type.kind === 'primitive' && type.name === 'void'));
                else if (!statement.isGenerator && !statement.returnType)
                {
                    // no annotation (arrow / function expression): the type of what the body returns, `void` if nothing
                    const returned = (functionStack.at(-1)?.returnTypes ?? []).filter((type): type is Type<any> => !!type && !(type.kind === 'primitive' && type.name === 'void'));
                    // (`c ? -1 : 1` returns the union of its literals, which widens like each of them: a union of them alone would be
                    // lowered as `i32`, which a caller of `(a, b) => number` reads as something else)
                    const widened = returned.flatMap(type => type.kind === 'union' && type.members.every(member => member.kind === 'literal') ? type.members : [type])
                        .map(type => type.kind === 'literal' ? type.parent as Type<any> : type);
                    const distinct = widened.filter((type, index) => widened.findIndex(other => other === type || typesEqual(other, type)) === index);
                    // `if (c) return 1;` then the end, or a bare `return;`: the result may be absent, which a number or a boolean
                    // can only say in the union (the other types are pointers, which can be null)
                    const mayBeAbsent = distinct.some(type => type.kind === 'primitive' && (type.name === 'number' || type.name === 'boolean'))
                        && !distinct.some(type => type.kind === 'primitive' && type.name === 'undefined')
                        && !isRuntimeSource((context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName ?? '')
                        && (returned.length < (functionStack.at(-1)?.returnTypes ?? []).filter(type => !!type).length || canReachEnd(statement.body));
                    if (mayBeAbsent)
                        distinct.push(undefinedType);
                    const numeric = (statement as { numberResult?: boolean }).numberResult && distinct.length > 0
                        && distinct.every(type => type.kind === 'primitive' && type.name === 'number'
                            || type.kind === 'native' && /^([iu](8|16|32|64)|float|double)$/.test((type.native as { kind: string }).kind));
                    statement.returnType = numeric ? numberType : distinct.length === 0 ? voidType : distinct.length === 1 ? distinct[0]! : { kind: 'union', members: distinct };
                }
            }
            finally
            {
                context.exitScope(statement);
                functionStack.pop();
            }

            // a generator returns an instance of its own class, declared here (and put in the module by the backend)
            if (statement.isGenerator)
            {
                const options = (context.executedPhases.resolveImport as unknown as { options: CompilationOptions<any> }).options;
                const className = generatorName(statement.name, isNested, (context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName ?? '');
                const declaration = generatorClass(options, className, yieldedType(yields));
                augmentResults(context, walker.inferType(declaration as unknown as LocatedASTNode, context, walker));
                const declared = context.lookupVariable(className)?.type;
                if (!declared)
                    return context.reportRecoverableError(`Could not declare the class of the generator '${statement.name}'`, statement.loc) as never;
                // callers see the class; then the body becomes the state machine, which is inferred like written code
                const signature = (statement as { hoistedSignature?: { returnType?: Type<any> } }).hoistedSignature;
                if (signature)
                    signature.returnType = declared;
                const bound = context.lookupVariable(statement.name);
                if (bound?.type.kind === 'function')
                    bound.type = { ...bound.type, returnType: declared };
                try
                {
                    lowerGenerator(statement as unknown as Record<string, any>, options, context as unknown as { getType(node: unknown): unknown }, className);
                }
                catch (error)
                {
                    if (error instanceof GeneratorLoweringError)
                        return context.reportRecoverableError(error.message, error.node['loc']) as never;
                    throw error;
                }
                // the program's walk declares it at the top level of the module (type-inference.ts)
                ((context as { generatorClasses?: unknown[] }).generatorClasses ??= []).push(Object.assign(declaration, { generatorAt: statement.loc?.start.offset ?? 0, generatorBinding: context.lookupVariable(className) }));
                // (what a class registers as the signature of its generator method)
                (statement as { generatorType?: Type<any> }).generatorType = declared;
                const lowered = walker.inferType(statement as unknown as LocatedASTNode, context, walker);
                // as for `async` below: the walk of the rewritten function types it by the written name of the class
                const type = context.getType(statement) as Type<any> | undefined;
                if (type?.kind === 'function')
                    context.setType(statement, { ...type, returnType: declared });
                return lowered as never;
            }

            if (statement.isAsync)
            {
                const options = (context.executedPhases.resolveImport as unknown as { options: CompilationOptions<any> }).options;
                const promise = context.lookupVariable('Promise')?.type;
                if (!promise)
                    return context.reportRecoverableError("'async' needs the 'Promise' runtime", statement.loc) as never;
                // what the promise holds: `Promise<T>` as written, else what every `return` gives
                const written = (declaredReturn as { typeArgs?: Type<any>[] } | undefined)?.typeArgs?.[0];
                const widened = returned.map(type => type.kind === 'literal' ? type.parent as Type<any> : type);
                const element = written ?? (widened.length && widened.every(type => type === widened[0] || typesEqual(type, widened[0]!)) ? widened[0] : undefined);
                const awaitedType = element && !(element.kind === 'primitive' && (element.name === 'void' || element.name === 'any')) ? element : undefined;
                const result = { ...promise, ...(awaitedType ? { awaitedType } : {}) } as Type<any>;
                const signature = (statement as { hoistedSignature?: { returnType?: Type<any> } }).hoistedSignature;
                if (signature)
                    signature.returnType = result;
                const bound = context.lookupVariable(statement.name);
                if (bound?.type.kind === 'function')
                    bound.type = { ...bound.type, returnType: result };
                try
                {
                    lowerGenerator(statement as unknown as Record<string, any>, options, context as unknown as { getType(node: unknown): unknown }, 'AsyncTask');
                }
                catch (error)
                {
                    if (error instanceof GeneratorLoweringError)
                        return context.reportRecoverableError(error.message, error.node['loc']) as never;
                    throw error;
                }
                const lowered = walker.inferType(statement as unknown as LocatedASTNode, context, walker);
                // the walk of the rewritten function gives a bare `Promise`: an arrow or a nested function is typed by what that walk
                // says (a top-level one by its signature above), so what the promise holds is put back
                const type = context.getType(statement) as Type<any> | undefined;
                if (type?.kind === 'function')
                    context.setType(statement, { ...type, returnType: result });
                const rebound = typeof statement.name === 'string' ? context.lookupVariable(statement.name) : undefined;
                if (rebound?.type.kind === 'function')
                    rebound.type = { ...rebound.type, returnType: result };
                return lowered as never;
            }

            // the hoisted binding of a top-level function without annotation was registered as returning `void`: it returns what its body returned
            const hoisted = typeof statement.name === 'string' ? context.lookupVariable(statement.name) : undefined;
            if (hoisted?.type.kind === 'function' && (statement.isGenerator || hoisted.type.returnType.kind === 'primitive' && hoisted.type.returnType.name === 'void') && statement.returnType)
                // (in place: the modules that import the function hold the same signature)
                hoisted.type.returnType = statement.returnType;

            if (context.currentPhase === 'inferType')
                context.setType(statement, {
                    kind: 'function',
                    parameters: (statement.parameters ?? []).map(parameter => ({
                        ...parameter,
                        type: parameter.declaredType ?? unknownType
                    })),
                    returnType: statement.returnType ?? voidType,
                    ...(generic?.length ? { typeParams: generic as never } : {}),
                });

            return context;
        })
{
}

/**
 * The type of `this` in a function that is not an arrow or a class member, when it reads `this` (or declares `this: T`): the `this:`
 * annotation; else, for an object-literal member, the literal; else `any` for a function expression and in plain JavaScript. A declared
 * function without any of those has no `this` (the error for it stays).
 */
function thisTypeOf(statement: FunctionDeclaration<any>, context: TypeInferenceContext<any>): Type<any> | undefined
{
    const node = statement as unknown as { name?: unknown; isArrow?: boolean; genericOwnerIsClass?: boolean; parameters?: { name?: unknown }[]; body?: unknown; declaredThis?: Type<any>; contextualThis?: Type<any> };
    if (typeof node.name !== 'string' || node.isArrow || node.genericOwnerIsClass || 'static' in node || 'visibility' in node)
        return undefined;
    if (node.parameters?.some(parameter => parameter.name === 'this'))
        return undefined;
    if (node.declaredThis)
        return node.declaredThis;
    if (!readsThis(node.body, new Set()))
        return undefined;
    if (node.name.startsWith('anonymous<'))
        return node.contextualThis ?? anyType;
    return isJavaScriptModule(context) ? anyType : undefined;
}

/** for a function that does not read `this`: its name, kept on its signature. Known before the body is inferred; a variable that holds the function has another name, and may hold another function later */
export function ignoringThis(declaration: { name?: string; parameters?: unknown; body?: unknown }): { ignoresThis?: string }
{
    return declaration.name && !readsThis([declaration.parameters, declaration.body], new Set()) ? { ignoresThis: declaration.name } : {};
}

function readsThis(node: unknown, seen: Set<unknown>): boolean
{
    if (!node || typeof node !== 'object' || seen.has(node))
        return false;
    seen.add(node);
    if (Array.isArray(node))
        return node.some(item => readsThis(item, seen));
    const record = node as Record<string, unknown>;
    if (record['type'] === 'parameter' || record['name'] === 'this' && typeof record['type'] === 'string' && record['type'] !== 'function-declaration')
        if (record['name'] === 'this')
            return true;
    // a nested function has a `this` of its own; an arrow shares ours
    if (record['type'] === 'function-declaration' && !record['isArrow'])
        return false;
    for (const key of Object.keys(record))
        if (key !== 'loc' && key !== 'declaredType' && key !== 'returnType' && key !== 'hoistedSignature' && readsThis(record[key], seen))
            return true;
    return false;
}

function admitsUndefined(type: Type<any> | undefined): boolean
{
    return type?.kind === 'union' && type.members.some(member => member.kind === 'primitive' && member.name === 'undefined');
}

/** says yes only where the end is plainly reached: a `switch` or a `try` is taken to return on every path */
function canReachEnd(statement: unknown): boolean
{
    const node = statement as Record<string, any> | undefined;
    if (!node)
        return true;
    switch (node['statementKind'])
    {
        case 'return':
        case 'switch':
        case 'try':
        // (the target of a jump is not followed)
        case 'break':
        case 'continue':
            return false;
        case 'block':
            return (node['statements'] as unknown[]).every(canReachEnd);
        case 'if':
            return !node['elseBranch'] || canReachEnd(node['thenBranch']) || canReachEnd(node['elseBranch']);
        // `while (true)` and `for (;;)` are left by a `return`
        case 'while':
        case 'do-while':
            return node['condition']?.name !== 'true' && node['condition']?.value !== true;
        case 'for':
            return node['loopType'] !== 'traditional' || !!node['condition'];
        case 'expression':
            return node['expression']?.operator !== 'throw';
        default:
            return true;
    }
}
