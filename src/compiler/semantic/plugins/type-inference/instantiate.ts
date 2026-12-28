import { markConstructorArguments } from './_structural.js';
import { templateOf } from '../../../runtime-classes.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';

import type { TypeInferenceContext, TypeInferenceAnalyzer } from '../type-inference.js';
import type { InstantiateExpression } from '../../../../parser/expressions/instantiate-expression.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { anyType, instanceOfClassValue, unknownType, type ClassType, type Type, type TypeReference } from './_types.js';
import { memberTypeOf } from './member.js';
import { bindTypeParams } from './call.js';
import { needsClassSpecialization, specializeInstantiatedClass } from './_generic-calls.js';
import { noteRestParameter } from './_call-spreads.js';
import { spreadIntoParameters } from '../../../plugins/ecmascript-base/spread-into-parameters.js';
import { resolveTypeReference, contextualizeObjectLiteral } from './_implicit-casts.js';
import { collectionAsArray } from '../../../plugins/ecmascript-base/collection-as-array.js';
import { substituteTypeParams } from './_type-match.js';
import { findClassDeclaration, lookupTypeAliasParams } from './_inheritance.js';
import { ConstantExpression, MemberExpression, ParameterExpression } from '../../../../parser/expressions/index.js';
import { widen } from './_narrowing.js';
import { protocolElementType } from './for-statement.js';
import { bufferForElements } from '../../../plugins/ecmascript-base/typed-array-argument.js';
import { isJavaScriptModule } from './_javascript.js';
import { asIterated, isIterated } from '../../../plugins/ecmascript-base/written-iteration.js';
import { iterableAsArray } from '../../../plugins/ecmascript-base/collection-argument.js';

/** `new RegExp(re, flags)` and `RegExp(re)` copy the pattern of an existing expression: `RegExp(re.source, flags)` */
export function copyPatternSource(call: { source?: unknown; method: unknown; arguments: unknown[] }, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): void
{
    if (call.source || walker.getFunctionName(call.method as never) !== 'RegExp' || call.arguments.length < 1)
        return;
    const first = call.arguments[0] as ExpressionLite;
    if (!context.getType(first))
    {
        const inferred = walker.inferType(first as unknown as LocatedASTNode, context, walker);
        augmentResults(context, inferred);
        call.arguments[0] = inferred.output ?? first;
    }
    const pattern = call.arguments[0] as ExpressionLite;
    const type = widen(context.getType(pattern));
    const isExpression = type?.kind === 'class' && type.name === 'RegExp'
        || type?.kind === 'typeRef' && (type.name === 'RegExp' || type.base?.kind === 'class' && type.base.name === 'RegExp');
    if (!isExpression)
        return;
    const loc = (pattern as { loc?: unknown }).loc;
    const source = Object.assign(new MemberExpression(pattern as never, Object.assign(new ConstantExpression('source'), { loc }) as never, false), { loc }) as unknown as LocatedASTNode;
    const inferred = walker.inferType(source, context, walker);
    augmentResults(context, inferred);
    call.arguments[0] = inferred.output ?? source;
}

/**
 * `new v(..)` where `v` is a value, not the name of a class: which function is constructed is only known at run time.
 * Gives the type of the new object; undefined when what `v` is declared as names a class, which is constructed directly.
 */
function constructedByValue(held: Type<any> | undefined): Type<any> | undefined
{
    switch (held?.kind)
    {
        // `c: typeof A`: an `A`, or an instance of a subclass
        case 'class':
            return held.classValue && !held.classValue.native ? held.classValue : undefined;
        case 'primitive':
            return held.name === 'any' || held.name === 'unknown' ? anyType : undefined;
        // a constructor function (`function Point(x) { this.x = x }`); a built-in one names its runtime function
        case 'function':
            return (held as { implementation?: string }).implementation ? undefined : anyType;
        default:
        {
            // `new () => T`
            const signatures = held as unknown as { statementKind?: string; constructors?: { returnType?: Type<any> }[] } | undefined;
            return signatures?.statementKind === 'interface-declaration' ? signatures.constructors?.[0]?.returnType : undefined;
        }
    }
}

/** what an object with a typed `[Symbol.iterator]()` gives */
function iteratedElement(type: Type<any> | undefined, context: TypeInferenceContext<any>, node: unknown): Type<any> | undefined
{
    return type?.kind === 'class' ? protocolElementType(type, context, (node as Located).loc) : undefined;
}

export class TypeInferenceInstantiateExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & InstantiateExpression, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & InstantiateExpression
        {
            return 'type' in expression && expression.type === ExpressionType.Instantiate;
        },

        function (
            expression: Located & InstantiateExpression,
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>
        )
        {
            // augmentResults(context, walker.inferType(expression.callExpression as ExpressionLite as Located & ExpressionLite, context, walker));


            let previous = expression.callExpression.source as ExpressionLite as Located & ExpressionLite | undefined;
            if (previous)
            {
                const sourceResult = walker.inferType(expression.callExpression.source as ExpressionLite as LocatedASTNode, context, walker)
                augmentResults(context, sourceResult);
                if (sourceResult.success)
                    previous = (sourceResult.output ?? previous) as Located & ExpressionLite | undefined;
            }
            // `new Uint8Array(n)` where `const Uint8Array = TypedArray<u8>`: a name for a native class makes that class's instance
            const constructedName = expression.callExpression.source ? undefined : (expression.callExpression.method as { type?: unknown, name?: unknown }).name;
            if (typeof constructedName === 'string' && (expression.callExpression.method as { type?: unknown }).type === ExpressionType.ParameterExpression)
            {
                const alias = context.lookupVariable(constructedName);
                let aliasedClass = alias && !alias.mutable ? alias.type : undefined;
                // (imported: what its module exports)
                if (aliasedClass?.kind === 'typeRef' && aliasedClass.modulePath)
                    aliasedClass = context.modules.get(aliasedClass.modulePath)?.output?.exports[aliasedClass.name!] ?? aliasedClass;
                if (aliasedClass?.kind === 'class' && (aliasedClass as { native?: unknown }).native && aliasedClass.name !== constructedName)
                    (expression.callExpression.method as { name?: unknown }).name = aliasedClass.name;
            }
            // `new Box(v)` on a class with template methods: its name is only known once the arguments are
            const specializesClass = needsClassSpecialization(expression.callExpression, context, walker);
            if (!specializesClass)
                augmentResults(context, walker.inferType(expression.callExpression.method as ExpressionLite as LocatedASTNode, context, walker, previous));

            // An object literal argument whose function members have unannotated parameters (`new Proxy(t, { get(target, key) { .. } })`)
            // takes them from the constructor's parameter type; it is inferred after the other arguments, which may bind type parameters.
            const functionMembersNeedingContext = (argument: unknown): { init: { source: any; member: any }[] } | undefined =>
            {
                const literal = argument as { newType?: string; init?: { source?: { type?: string; name?: unknown; parameters?: { declaredType?: unknown }[] } }[] };
                if (literal.newType !== '{' || !literal.init)
                    return undefined;
                return literal.init.some(member => member.source?.type === 'function-declaration' && typeof member.source.name === 'string' && member.source.name.startsWith('anonymous<')
                    && member.source.parameters?.some(parameter => !parameter.declaredType)) ? literal as never : undefined;
            };
            // `new Map(xs.map(x => [key, value]))`: the constructor takes `Iterable<readonly [K, V]>`, so the pair is a tuple, not an array
            const constructed = expression.callExpression.method as unknown as { name?: unknown; value?: unknown };
            if (templateOf(String(constructed.name ?? constructed.value)) === 'Map' && expression.callExpression.arguments.length === 1)
                markEntryLiterals(expression.callExpression.arguments[0]);
            const lateArguments: number[] = [];
            for (let argumentIndex = 0; argumentIndex < expression.callExpression.arguments.length; argumentIndex++)
                if (functionMembersNeedingContext(expression.callExpression.arguments[argumentIndex]!))
                    lateArguments.push(argumentIndex);
            const own = typeof constructedName === 'string' ? context.lookupVariable(constructedName)?.type : undefined;
            // (the arguments of a class that captures are laid out at run time)
            const ownParameters = own?.kind === 'class' && !own.native && !own.capturing ? own.constructorParameters : undefined;
            const listed = spreadIntoParameters(expression as never, expression.callExpression, () => ownParameters, context, node => augmentResults(context, walker.inferType(node, context, walker)));
            if (listed)
                return context.pass(listed as ASTNode as LocatedASTNode);
            for (let i = 0; i < expression.callExpression.arguments.length; i++)
            {
                if (lateArguments.includes(i))
                    continue;
                const newArg = walker.inferType(expression.callExpression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
                augmentResults(context, newArg);
                if (newArg.output)
                    expression.callExpression.arguments[i] = newArg.output as any;
            }
            // `new Set(set)` / `new Map(map)`: the constructors take an array, so the collection is handed over as its `values()` / `entries()`
            const copied = templateOf(String(constructed.name ?? constructed.value));
            const infer = (node: ExpressionLite): ExpressionLite =>
            {
                const result = walker.inferType(node as unknown as LocatedASTNode, context, walker);
                augmentResults(context, result);
                return (result.output ?? node) as ExpressionLite;
            };
            if ((copied === 'Map' || copied === 'Set') && expression.callExpression.arguments.length === 1)
            {
                const data = expression.callExpression.arguments[0] as unknown as ExpressionLite;
                const type = context.getType(data);
                // (plain JavaScript: only the runtime knows what a collection is iterated as, once its prototype changed)
                const walked = isJavaScriptModule(context) && isIterated(type, context);
                const asArray = (walked ? undefined : collectionAsArray(data, type, context, infer))
                    ?? iterableAsArray(data, type, () => iteratedElement(type, context, data), copied, context, infer) ?? data;
                expression.callExpression.arguments[0] = (walked ? asArray : asIterated(asArray, data, type, -1, context, infer)) as never;
            }
            else if (!expression.callExpression.source && expression.callExpression.arguments.length)
            {
                const first = expression.callExpression.arguments[0] as unknown as ExpressionLite;
                const buffer = bufferForElements(context.lookupVariable(String(constructed.name ?? constructed.value))?.type, first, context.getType(first), context, infer,
                    () => collectionAsArray(first, context.getType(first), context, infer));
                if (buffer)
                    expression.callExpression.arguments[0] = buffer as never;
            }
            if (specializesClass)
            {
                specializeInstantiatedClass(expression.callExpression, context, walker);
                augmentResults(context, walker.inferType(expression.callExpression.method as ExpressionLite as LocatedASTNode, context, walker, previous));
            }
            copyPatternSource(expression.callExpression, context, walker);
            if (lateArguments.length)
            {
                const className = expression.callExpression.source ? undefined : walker.getFunctionName(expression.callExpression.method);
                let classType = className ? context.lookupVariable(className)?.type : undefined;
                if (classType?.kind === 'typeRef' && classType.modulePath)
                    classType = context.modules.get(classType.modulePath)?.output?.exports[classType.name!] ?? classType;
                const importedModule = (context.lookupVariable(className ?? '')?.type as { modulePath?: string } | undefined)?.modulePath;
                const declaration = classType?.kind === 'class' ? findClassDeclaration(context, classType.name, importedModule) : undefined;
                const constructorParameters: { type: Type<any> }[] | undefined = classType?.kind === 'class'
                    ? classType.constructors[0]?.parameters
                        ?? ((declaration?.constructor?.parameters ?? []) as { declaredType?: Type<any> }[]).map(parameter => ({ type: parameter.declaredType ?? anyType }))
                    : undefined;
                const names = new Set(((classType?.kind === 'class' ? classType.typeParams : undefined) as { name: string }[] | undefined ?? []).map(param => param.name));
                const bindings = new Map<string, Type<any>>();
                constructorParameters?.forEach((parameter, i) =>
                {
                    const argument = expression.callExpression.arguments[i] as ExpressionLite | undefined;
                    const argumentType = argument && !lateArguments.includes(i) ? context.getType(argument) : undefined;
                    if (argumentType)
                        bindTypeParams(parameter.type, argumentType, names, bindings);
                });
                for (const i of lateArguments)
                {
                    const declared = constructorParameters?.[i]?.type;
                    const substituted = declared && bindings.size ? substituteTypeParams(declared, bindings) : declared;
                    let expected = substituted ? resolveTypeReference(substituted, context) : undefined;
                    // an interface of the class's own module (`ProxyHandler<T>` for `Proxy`) is not in scope here: read it from that module's exports
                    if (substituted?.kind === 'typeRef' && importedModule && (!expected || expected.kind === 'typeRef'))
                    {
                        const named = (substituted.base?.kind === 'typeRef' ? substituted.base : substituted) as { name?: string };
                        const exported = named.name ? context.modules.get(importedModule)?.output?.exports[named.name] as Type<any> | undefined : undefined;
                        if (exported?.kind === 'generic' && exported.base)
                            expected = substituteTypeParams(exported.base, new Map((exported.typeParams as { name: string }[]).map((param, index) => [param.name, substituted.typeArgs?.[index] ?? anyType] as const)));
                        else if (exported)
                        {
                            // a generic interface: its parameters (registered by name) take the arguments of the reference
                            const parameterNames = named.name ? lookupTypeAliasParams(named.name) : undefined;
                            expected = parameterNames?.length
                                ? substituteTypeParams(exported, new Map(parameterNames.map((parameter, index) => [parameter, substituted.typeArgs?.[index] ?? anyType] as const)))
                                : exported;
                        }
                    }
                    const literal = expression.callExpression.arguments[i] as unknown as { init: { source: { type?: string; parameters?: { declaredType?: Type<any> }[] }; member: { name?: unknown; value?: unknown } }[] };
                    if (expected?.kind === 'object')
                        for (const member of literal.init)
                        {
                            if (member.source?.type !== 'function-declaration')
                                continue;
                            const key = String(member.member?.name ?? member.member?.value);
                            let callback = expected.properties.get(key)?.type;
                            // an optional member (`get?: (..) => ..`) is a union with `undefined`
                            if (callback?.kind === 'union')
                                callback = callback.members.find(candidate => candidate.kind === 'function');
                            if (callback?.kind === 'function')
                                member.source.parameters?.forEach((parameter, j) =>
                                {
                                    const parameterType = callback.parameters[j]?.type;
                                    if (!parameter.declaredType && parameterType)
                                        parameter.declaredType = bindings.size ? substituteTypeParams(parameterType, bindings) : parameterType;
                                });
                        }
                    const newArg = walker.inferType(expression.callExpression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
                    augmentResults(context, newArg);
                    if (newArg.output)
                        expression.callExpression.arguments[i] = newArg.output as any;
                }
            }

            let returnType: Type<any> | undefined;

            if (!expression.callExpression.source)
            {
                const functionName = walker.getFunctionName(expression.callExpression.method);
                if (!functionName)
                    return context.reportUnrecoverableError('cannot find function ', expression.loc);
                const f = context.lookupVariable(functionName);
                let type = f?.type;
                const importedFrom = (type as { modulePath?: string } | undefined)?.modulePath;
                if (type?.kind === 'typeRef')
                {
                    if (type.modulePath)
                    {
                        type = context.modules.get(type.modulePath!)?.output?.exports[type.name!];
                        if (type)
                        {
                            if ((f?.type as TypeReference<any>).typeArgs?.length)
                                f!.type = context.resolveGenericOf!(type, (f?.type as TypeReference<any>).typeArgs!);
                            else
                                f!.type = type;

                        }
                    }
                    if (type?.kind === 'typeRef' && type.typeArgs?.length)
                    {
                        type = context.resolveGeneric!(type);
                    }
                }
                if (type?.kind === 'function')
                    returnType = type.returnType;
                // `new v()` where `v` holds the function to construct
                const classBound = !!(f as { classBinding?: boolean } | undefined)?.classBinding;
                // (a class that captures is a value wherever it is named: which one is only known at run time)
                const constructed = type?.kind === 'class' && type.capturing ? type
                    : f && !classBound && !findClassDeclaration(context, functionName, importedFrom) ? constructedByValue(type) : undefined;
                if (constructed)
                {
                    returnType = constructed;
                    type = undefined;
                    (expression as { dynamicNew?: boolean }).dynamicNew = true;
                    // the callee is read as a value
                    const read = Object.assign(new ParameterExpression(functionName), { loc: expression.loc }) as unknown as LocatedASTNode;
                    const inferred = walker.inferType(read, context, walker);
                    augmentResults(context, inferred);
                    expression.callExpression.method = (inferred.output ?? read) as never;
                }
                // `new Foo()` is an instance, not the class `Foo` names
                type = instanceOfClassValue(type);
                if (type?.kind === 'class')
                {
                    // `new Map<string, X>()`: bind the class's type parameters to the explicit type arguments
                    const typeArgs = expression.callExpression.typeArgs as Type<any>[] | undefined;
                    returnType = typeArgs?.length && type.typeParams?.length
                        ? { kind: 'typeRef', name: type.name, base: type, typeArgs } as Type<any>
                        : type;
                    // `new C([1, 2])`: a literal is built as the constructor's parameter says, as for a function (`i32[]`, not an array of slots)
                    if (!type.typeParams?.length)
                    {
                        const declared: { type?: Type<any> | undefined; rest?: boolean | undefined }[] = type.constructors[0]?.parameters
                            ?? (findClassDeclaration(context, type.name, importedFrom)?.constructor?.parameters ?? []).map(parameter => ({ type: parameter.declaredType as Type<any> | undefined, rest: parameter.rest }));
                        noteRestParameter(expression, declared);
                        expression.callExpression.arguments.forEach((argument, index) =>
                        {
                            if (!declared[index]?.rest)
                                contextualizeObjectLiteral(argument as ExpressionLite, declared[index]?.type, context);
                        });
                    }
                    else if (typeArgs?.length)
                        markConstructorArguments(expression, expression.callExpression.arguments as ExpressionLite[], type, typeArgs, context);
                    // `new Box(5)`: no explicit type arguments, the constructor's parameters bind them (`T` from the argument types)
                    if (!typeArgs?.length && type.typeParams?.length)
                    {
                        const names = new Set((type.typeParams as { name: string }[]).map(param => param.name));
                        const bindings = new Map<string, Type<any>>();
                        const declaration = findClassDeclaration(context, type.name, importedFrom);
                        const parameters: { type: Type<any> }[] = type.constructors[0]?.parameters
                            ?? ((declaration?.constructor?.parameters ?? []) as { declaredType?: Type<any> }[]).map(parameter => ({ type: parameter.declaredType ?? anyType }));
                        expression.callExpression.arguments.forEach((argument, index) =>
                        {
                            const argumentType = context.getType(argument as ExpressionLite);
                            const parameter = parameters[index];
                            if (argumentType && parameter)
                                bindTypeParams(parameter.type, argumentType, names, bindings);
                        });
                        if (bindings.size)
                            markConstructorArguments(expression, expression.callExpression.arguments as ExpressionLite[], type, (type.typeParams as { name: string }[]).map(param => bindings.get(param.name) ?? anyType), context);
                        if (bindings.size)
                            returnType = {
                                kind: 'typeRef', name: type.name, base: type,
                                typeArgs: (type.typeParams as { name: string }[]).map(param => bindings.get(param.name) ?? anyType),
                            } as Type<any>;
                    }
                }
                // if (type?.kind === 'native' && type.constructors)
                // {
                //     context.findOverload!(expression.callExpression, type.constructors, ...expression.callExpression.arguments);
                //     returnType = type;
                // }
                // an import cycle (`runner` -> `context` -> `types` -> `runner`): the module of the class is not inferred yet, but its declaration is parsed
                if (!returnType && findClassDeclaration(context, functionName, importedFrom))
                    returnType = { kind: 'typeRef', name: functionName, ...(importedFrom ? { modulePath: importedFrom } : {}), typeArgs: [] } as Type<any>;
                if (!returnType)
                    return context.reportRecoverableError(`Unable to infer return type for call expression ${functionName}`, expression.loc);
                context.setType(expression, returnType!);
            }
            else
            {
                const member = memberTypeOf(context.getType(expression.callExpression)!, (expression.callExpression.method as ConstantExpression<string>).value, context, expression.loc, false);
                if (member)
                    context.setType(expression, member);
                else
                    context.reportRecoverableError('unable to determine type of new ' + expression.callExpression);
            }

            // context.setType(expression, (context.getType(expression.callExpression) as ClassType<any>).instanceType);
            return context;

            // const inferredType = context.getType(expression.callExpression)
            //     ?? unknownType;
            // context.setType(expression, inferredType);
            // return context;
        })
{

}

/** `xs.map(x => [k, v])` as the argument of `new Map(..)`: the pairs the callback returns are tuples */
function markEntryLiterals(argument: unknown): void
{
    const call = argument as { type?: string; method?: { type?: string; value?: unknown; name?: unknown }; arguments?: unknown[] } | undefined;
    if (call?.type !== 'call' || (call.method?.value ?? call.method?.name) !== 'map')
        return;
    const callback = call.arguments?.[0] as { type?: string; body?: unknown } | undefined;
    if (callback?.type !== 'function-declaration')
        return;
    const visit = (node: unknown): void =>
    {
        if (typeof node !== 'object' || node === null)
            return;
        const candidate = node as { statementKind?: string; type?: string; value?: { newType?: string; init?: unknown[] } };
        if (candidate.type === 'function-declaration')
            return;
        if (candidate.statementKind === 'return')
        {
            // (`[k, v] as const` is the same pair)
            const written = candidate.value as { operator?: string; left?: unknown; newType?: string; init?: unknown[] } | undefined;
            const pair = (written?.operator === 'as' ? written.left : written) as { newType?: string; init?: unknown[]; entryTuple?: boolean } | undefined;
            if (pair?.newType === '[' && pair.init?.length === 2)
                pair.entryTuple = true;
            return;
        }
        for (const [key, child] of Object.entries(node))
        {
            if (key === 'loc' || key === 'parent')
                continue;
            if (Array.isArray(child))
                child.forEach(visit);
            else
                visit(child);
        }
    };
    visit(callback.body);
}
