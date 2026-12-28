import { arrayLayoutOf } from './_implicit-casts.js';
import { resolveTypeReference } from './_implicit-casts.js';
import { lookupRegisteredClass } from './_inheritance.js';
import { applyFacts, factsOf } from './_narrowing.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';

import type { ForStatement, Statement } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { i64Type, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { memberTypeOf } from './member.js';
import { anyType, ArrayClassType, type ClassType, stringType, undefinedType, unknownType, type Type, type UnionType } from './_types.js';
import { excludeFromUnion, isAssignableTo, isImplicitlyConvertible, typesEqual } from './_type-match.js';
import { declarationsOf, hiddenByLoop } from '../../../../parser/helpers/declaration-group.js';
import { walkCollection } from '../../../plugins/ecmascript-base/collection-loop.js';
import { isString, spreadAsArray } from '../../../plugins/ecmascript-base/any-spread.js';
import { followReplacedMethod } from '../../../plugins/ecmascript-base/replaced-collection-loop.js';
import { readUntypedElement } from '../../../plugins/ecmascript-base/untyped-collection-loop.js';
import { asIteratedLoop } from '../../../plugins/ecmascript-base/written-iteration.js';
import { writtenIterationOf } from './_written-iteration.js';
import { isJavaScriptModule } from './_javascript.js';
import type { CompilationOptions } from '../../../types.js';
import type { PendingDeclarations } from './_pending.js';
import { CallExpression, ConstantExpression, type ParameterExpression } from '../../../../parser/expressions/index.js';

export class TypeInferenceForStatementWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & ForStatement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>
        ('inferType', function (expression: LocatedASTNode): expression is Located & ForStatement
        {
            return 'statementKind' in expression && expression.statementKind === 'for';
        },
            function (
                statement: Located & (ForStatement),
                context: TypeInferenceContext<any>,
                walker: TypeInferenceAnalyzer<any>
            )
            {
                switch (statement.loopType)
                {
                    case 'for-in':
                        {
                            augmentResults(context, walker.inferType(statement.object, context, walker));
                            const objectType = context.getType(statement.object)!;
                            if (!objectType)
                                return context.reportRecoverableError('unable to determine type', (statement.object as unknown as Located).loc);
                            const keyType = objectType.kind === 'object' ? objectType.indexSignature ? objectType.indexSignature.keyType : { kind: 'union', members: Array.from(objectType.properties.keys().map(s => ({ kind: 'literal', value: s }))) } as UnionType<any> : stringType;

                            context.enterScope(statement);
                            try
                            {
                                if (typeof statement.variable === 'string')
                                    context.registerVariable({
                                        name: statement.variable,
                                        type: keyType,
                                        mutable: true,
                                        exported: false,
                                    });
                                else
                                {
                                    if ((statement.variable as { newType?: string }).newType === '[')
                                    {
                                        if (typesEqual(ArrayClassType, keyType) || isAssignableTo(ArrayClassType, keyType) || isImplicitlyConvertible(ArrayClassType, keyType))
                                        {
                                            for (const element of (statement.variable as unknown as { init: { source?: unknown }[] }).init)
                                                context.registerVariable({
                                                    name: (element!.source as ParameterExpression<any>).name,
                                                    type: keyType,
                                                    mutable: false,
                                                    exported: false,
                                                });
                                        }

                                    }
                                }
                                augmentResults(context, walker.inferType(statement.body, context, walker));
                            } finally
                            {
                                context.exitScope(statement);
                            }
                            return context;
                        }
                    case 'for-of':
                        {
                            const iterableResult = walker.inferType(statement.iterable, context, walker);
                            augmentResults(context, iterableResult);
                            // operators with a `replace` (`a ?? b`) hand back a new node: it owns the type
                            if (iterableResult.output && iterableResult.output !== (statement.iterable as unknown))
                                (statement as { iterable: unknown }).iterable = iterableResult.output;
                            const infer = (node: ExpressionLite) =>
                            {
                                const inferred = walker.inferType(node as LocatedASTNode, context, walker);
                                augmentResults(context, inferred);
                                return (inferred.output ?? node) as ExpressionLite;
                            };
                            // (a plain class that hands out the iterator of a native one, `[Symbol.iterator]() { return this.items.values(); }`: that iterator)
                            if (handsOutNative(context.getType(statement.iterable), context))
                            {
                                const loc = (statement.iterable as unknown as Located).loc;
                                (statement as { iterable: unknown }).iterable = Object.assign(new CallExpression(statement.iterable as never, Object.assign(new ConstantExpression('__iterator'), { loc }) as never, [], false), { loc });
                                return walker.inferType(statement as never, context, walker) as never;
                            }
                            // (a collection that the body changes: one element at a time)
                            if (walkCollection(statement as never, node => context.getType(node), (context.executedPhases.resolveImport as unknown as { options: CompilationOptions<any> }).options))
                            {
                                readUntypedElement(statement as never, context, infer);
                                followReplacedMethod(statement as never, context, infer);
                                return walker.inferType(statement as never, context, walker) as never;
                            }
                            const source = statement.iterable, sourceType = context.getType(source);
                            // (a string: the array of its characters)
                            const given = context.getType(statement.iterable);
                            if (isString(given))
                                (statement as { iterable: unknown }).iterable = spreadAsArray(statement.iterable, given, context, infer) ?? statement.iterable;
                            let rawIterableType = context.getType(statement.iterable);
                            // a native class iterates what its `[Symbol.iterator]()` hands out (an array: `Map` its entries, `Set` its values);
                            // a plain class's iterator is walked by the emitter (`next()` until `done`)
                            // (one that may be absent is iterated as well: `names: Set<string> | undefined`, narrowed or not)
                            const members = rawIterableType?.kind === 'union' ? rawIterableType.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))) : [];
                            const held = members.length === 1 ? members[0] : rawIterableType;
                            if (iteratesNatively(held, context))
                            {
                                const loc = (statement.iterable as unknown as Located).loc;
                                const call = Object.assign(new CallExpression(statement.iterable as never, Object.assign(new ConstantExpression('__iterator'), { loc }) as never, [], false), { loc, compilerCall: true });
                                const converted = walker.inferType(call as unknown as LocatedASTNode, context, walker);
                                augmentResults(context, converted);
                                (statement as { iterable: unknown }).iterable = converted.output ?? call;
                                rawIterableType = context.getType(statement.iterable);
                            }
                            (statement as { iterable: unknown }).iterable = asIteratedLoop(statement.iterable, source, sourceType, context);
                            // non-strict null semantics: iterating `T | undefined` iterates `T`
                            if (rawIterableType?.kind === 'union')
                            {
                                const present = rawIterableType.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
                                if (present.length === 1)
                                    rawIterableType = present[0];
                            }
                            // `Iterable<T>` is an `Array<T>` (arrays, Sets and Maps are native)
                            if (rawIterableType?.kind === 'typeRef' && rawIterableType.base?.kind === 'generic' && rawIterableType.base.name === 'Iterable')
                                rawIterableType = { kind: 'typeRef', name: 'Array', typeArgs: rawIterableType.typeArgs ?? [] } as Type<any>;
                            if (!rawIterableType)
                                return context.reportRecoverableError('unable to determine the type of the iterated expression', (statement.iterable as unknown as Located).loc);
                            let iterableType = context.resolveGeneric!(rawIterableType);
                            // `Gen<number>` naming a plain generic class: the class, whose `__iterator()` says what it yields
                            if (iterableType.kind === 'typeRef' && iterableType.typeArgs?.length && !iterableType.modulePath)
                            {
                                const resolved = resolveTypeReference(iterableType, context);
                                if (resolved?.kind === 'class' && resolved.native === false)
                                    iterableType = resolved;
                            }

                            // a specialized array class (`Iterable<number>` resolves to one) remembers its element type
                            const appliedElement = iterableType.kind === 'class' && iterableType.name === 'Array' ? iterableType.appliedTypeArgs?.[0] as Type<any> | undefined : undefined;
                            // an object with `__iterator()` (the `Symbol.iterator` of the dialect): its elements are what `next()` yields as `value`
                            // (an array is iterated as it is, never through `next()`: its `[Symbol.iterator]()` is itself)
                            let protocolElement = iterableType.kind === 'class' && iterableType.native === false && iterableType.name !== 'Array' ? protocolElementType(iterableType, context, (statement.iterable as unknown as Located).loc) : undefined;
                            // `Gen<number>`: `value: T` is a number
                            const typeArgs = rawIterableType.kind === 'typeRef' ? rawIterableType.typeArgs : iterableType.kind === 'class' ? iterableType.appliedTypeArgs : undefined;
                            const origin = iterableType.kind === 'class' ? iterableType.genericOrigin ?? iterableType : undefined;
                            if (protocolElement && typeArgs?.length && origin?.typeParams?.length)
                            {
                                // (a plain class stores `T` boxed: its parameter is then named `T$box`, and its uses `T` or `~T`)
                                const written = (protocolElement.kind === 'typeRef' || protocolElement.kind === 'typeParam' ? protocolElement.name ?? '' : '').replace(/^~/, '');
                                const position = origin.typeParams.findIndex(param => param.name.replace(/^~|\$box$/g, '') === written);
                                protocolElement = position >= 0 ? (typeArgs as Type<any>[])[position] ?? unknownType : protocolElement;
                            }
                            // an `i32[]` (a `TypedArray<i32>`, however it is named): its raw elements
                            const layout = arrayLayoutOf(iterableType, context);
                            let elementType = layout?.raw ? layout.element! : protocolElement ?? appliedElement ?? (iterableType.kind === 'typeRef' && !iterableType.base && iterableType.name === 'Array' && iterableType.typeArgs?.[0] ? iterableType.typeArgs[0] as Type<any> : iterableType.kind === 'class' ? iterableType.instanceType.indexSignature ? excludeFromUnion(iterableType.instanceType.indexSignature.valueType, undefinedType) : { kind: 'union', members: Array.from(iterableType.instanceType.properties.values().map(s => s.type)) } as UnionType<any> : unknownType);

                            // (nothing is known of what an `any` gives)
                            if (iterableType.kind === 'primitive' && iterableType.name === anyType.name)
                                elementType = anyType;
                            // (plain JavaScript has no type to keep: whatever another iterator gives)
                            if (isJavaScriptModule(context) && writtenIterationOf(statement.iterable))
                                elementType = anyType;
                            if (elementType.kind === 'typeRef')
                                elementType = context.lookupVariable(elementType.name!)?.type ?? elementType;

                            // kept for the generator rewrite, which declares the loop variable itself
                            (statement as { elementType?: Type<any> }).elementType = elementType;

                            context.enterScope(statement);
                            try
                            {
                                if (typeof statement.variable === 'string')
                                    context.registerVariable({
                                        name: statement.variable,
                                        type: elementType,
                                        mutable: true,
                                        exported: false,
                                    });
                                else
                                {
                                    if ((statement.variable as { newType?: string }).newType === '[')
                                    {
                                        if (typesEqual(ArrayClassType, elementType) || isAssignableTo(ArrayClassType, elementType) || isImplicitlyConvertible(ArrayClassType, elementType))
                                        {
                                            for (const element of (statement.variable as unknown as { init: { source?: unknown }[] }).init)
                                                context.registerVariable({
                                                    name: (element!.source as ParameterExpression<any>).name,
                                                    type: elementType,
                                                    mutable: false,
                                                    exported: false,
                                                });
                                        }

                                    }
                                }
                                augmentResults(context, walker.inferType(statement.body, context, walker));
                            } finally
                            {
                                context.exitScope(statement);
                            }
                            return context;
                        }
                    case 'traditional':
                    default:
                    {
                        const hidden = hiddenByLoop(statement.initializer, context.currentScope.variables, (context as PendingDeclarations).pendingTopLevel);
                        if (statement.initializer)
                        {
                            const declarations = declarationsOf(statement.initializer);
                            for (let i = 0; i < declarations.length; i++)
                            {
                                const initResult = walker.inferType(declarations[i]!, context, walker);
                                augmentResults(context, initResult);
                                if (!initResult.success || !initResult.output)
                                    continue;
                                if (declarations[i] === statement.initializer)
                                    statement.initializer = initResult.output as Located & Statement | undefined;
                                else
                                    declarations[i] = initResult.output as Located & Statement;
                            }
                        }
                        if (statement.condition)
                        {
                            const conditionResult = walker.inferType(statement.condition, context, walker);
                            augmentResults(context, conditionResult);
                            if (conditionResult.success && conditionResult.output)
                                statement.condition = conditionResult.output as Located & ExpressionLite | undefined;
                        }
                        // the body and the increment run while the condition holds: they see what it narrows
                        // (`for (let c: Type | undefined = t; c?.kind === 'class'; c = c.superClass)`), as an `if` branch does
                        const facts = statement.condition ? factsOf(context.getType(statement.condition)) : [];
                        if (statement.increment)
                        {
                            const incrementNode = statement.increment;
                            if (facts.length)
                                applyFacts(context, incrementNode, facts, 'whenTrue');
                            try
                            {
                                const incrementResult = walker.inferType(statement.increment, context, walker);
                                augmentResults(context, incrementResult);
                                if (incrementResult.success && incrementResult.output)
                                    statement.increment = incrementResult.output as Located & ExpressionLite | undefined;
                            }
                            finally
                            {
                                if (facts.length)
                                    context.exitScope(incrementNode);
                            }
                        }
                        const bodyNode = statement.body;
                        if (facts.length)
                            applyFacts(context, bodyNode, facts, 'whenTrue');
                        try
                        {
                            const bodyResult = walker.inferType(statement.body, context, walker);
                            augmentResults(context, bodyResult);
                            if (bodyResult.success && bodyResult.output)
                                statement.body = bodyResult.output as Located & Statement;
                        }
                        finally
                        {
                            if (facts.length)
                                context.exitScope(bodyNode);
                        }
                        hidden.restore();

                        return context;
                    }
                }
            }
        )
{
}


/** the type of `value` in what `next()` returns, for a class whose `__iterator()` hands out an iterator (undefined when the class has no `__iterator`) */
export function protocolElementType(iterable: ClassType<any>, context: TypeInferenceContext<any>, loc: Located['loc']): Type<any> | undefined
{
    const factory = iterable.instanceType.kind === 'object' ? iterable.instanceType.properties.get('__iterator')?.type : undefined;
    if (factory?.kind !== 'function')
        return undefined;
    const next = memberTypeOf(factory.returnType, 'next', context, loc, false);
    if (next?.kind !== 'function')
        return undefined;
    const value = memberTypeOf(next.returnType, 'value', context, loc, false);
    return value ?? unknownType;
}

/** whether `type` is a plain class whose `[Symbol.iterator]()` returns an instance of a native class that has one too */
function handsOutNative(type: Type<any> | undefined, context: TypeInferenceContext<any>): boolean
{
    const resolved = type?.kind === 'typeRef' ? type.base?.kind === 'class' ? type.base : resolveTypeReference(type, context) : type;
    if (resolved?.kind !== 'class' || resolved.native !== false)
        return false;
    let factory: Type<any> | undefined;
    for (let current: Type<any> | undefined = resolved; !factory && current?.kind === 'class'; current = current.superClass as Type<any> | undefined)
        factory = (current.instanceType as { properties?: Map<PropertyKey, { type: Type<any> }> }).properties?.get('__iterator')?.type;
    return factory?.kind === 'function' && iteratesNatively(factory.returnType, context);
}

/** whether `type` is a native class with a `[Symbol.iterator]()` (`__iterator`), inherited or its own */
function iteratesNatively(type: Type<any> | undefined, context: TypeInferenceContext<any>): boolean
{
    const resolved = type?.kind === 'class' ? type
        : type?.kind === 'typeRef' ? (type.base?.kind === 'class' ? type.base : resolveTypeReference(type, context)) : undefined;
    // (an array is iterated as it is: its `[Symbol.iterator]()` is itself)
    if (resolved?.kind !== 'class' || resolved.name === 'Array')
        return false;
    // (a type written before its class was complete, `names: Set<string> | undefined`, refers to an early copy of it: the registered one is complete)
    for (const candidate of [resolved, lookupRegisteredClass(resolved.name)])
    {
        if (candidate?.kind !== 'class' || candidate.native === false)
            continue;
        for (let current: Type<any> | undefined = candidate; current?.kind === 'class'; current = current.superClass as Type<any> | undefined)
            if (current.instanceType.kind === 'object' && current.instanceType.properties.has('__iterator'))
                return true;
    }
    return false;
}
