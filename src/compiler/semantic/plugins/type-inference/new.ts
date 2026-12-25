import type { DeclaredTuple } from './_tuple-literals.js';
import { templateOf } from '../../../runtime-classes.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { NewExpression } from '../../../../parser/expressions/new-expression.js';

import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { i32Type, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { anyType, ArrayClassType, isNativeElementType, neverType, undefinedType, unknownType, type Type } from './_types.js';
import type { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { nativeArray } from './_generic-calls.js';
import { resolveNamed } from './interface.js';
import { collectionAsArray } from './_implicit-casts.js';
import { isAssignableTo, typesEqual } from './_type-match.js';
import type { ParameterExpression } from '../../../../parser/expressions/index.js';

export class TypeInferenceNewExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & NewExpression<any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & NewExpression<any>
        {
            return 'type' in expression && expression.type === ExpressionType.NewExpression;
        },

        function (
            expression: Located & NewExpression<any>,
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>
        )
        {
            // `{ n: 3, f() { return this.n; } }`: `this` in a method (or a function expression stored in a property) is the object
            // literal itself; its type is filled in below, once the literal has one (unless the parameter it is given for says what `this` is)
            const literalThis = { kind: 'object', callSignatures: [], properties: new Map() } as unknown as Type<any>;
            if (expression.newType === '{')
                for (const initExpr of expression.init)
                {
                    const member = initExpr.source as unknown as { type?: string; isArrow?: boolean; name?: unknown; ofProperties?: boolean };
                    if (member?.type === 'spread')
                        member.ofProperties = true;
                    if (member?.type === 'function-declaration' && !member.isArrow && typeof member.name === 'string' && member.name.startsWith('anonymous<') && !(initExpr as { accessor?: unknown }).accessor)
                        (member as { contextualThis?: Type<any> }).contextualThis = (expression as { membersThis?: Type<any> }).membersThis ?? literalThis;
                }
            for (const initExpr of expression.init)
            {
                // `{ [expr]: v }`: the computed key is an expression of its own
                const key = initExpr.member as unknown as { name?: unknown; value?: unknown; type?: unknown } | undefined;
                if (key && typeof key === 'object' && key.type !== undefined && ((initExpr as { computed?: boolean }).computed || typeof key.name !== 'string' && typeof key.value !== 'string'))
                {
                    const inferredKey = walker.inferType(key as unknown as LocatedASTNode, context, walker);
                    augmentResults(context, inferredKey);
                    if (inferredKey.output && inferredKey.output !== (key as unknown))
                        (initExpr as { member: unknown }).member = inferredKey.output;
                    if (!context.success)
                        return context;
                }
                const inferred = walker.inferType(initExpr.source as ExpressionLite as LocatedASTNode, context, walker);
                augmentResults(context, inferred);
                // operators with a `replace` hook (`as`, `??`, `x++`) hand back a new node
                if (inferred.output && inferred.output !== (initExpr.source as unknown))
                    (initExpr as { source: unknown }).source = inferred.output;
                if (!context.success)
                    return context;
                // `[...map]` / `[...set]`: the entries / values of the collection are what is spread
                const spread = initExpr.source as unknown as { type?: string; source?: ExpressionLite };
                if (expression.newType === '[' && spread.type === 'spread' && spread.source)
                {
                    const asArray = collectionAsArray(spread.source, context.getType(spread.source), context, node => { const result = walker.inferType(node as unknown as LocatedASTNode, context, walker); return (result.output ?? node) as ExpressionLite; }, true);
                    if (asArray)
                    {
                        spread.source = asArray;
                        context.setType(initExpr.source as ExpressionLite, context.getType(asArray)!);
                    }
                }
            }

            if (expression.newType == '{')
                context.setType(expression, {
                    kind: 'object',
                    callSignatures: [],
                    // `{ ...proxy }`: the copy holds what the property hook (`__get`) answers, so it keeps the index signature of the source class
                    indexSignature: (() =>
                    {
                        for (const m of expression.init)
                        {
                            if ((m.source as { type?: string }).type !== 'spread')
                                continue;
                            let spread = context.getType(m.source);
                            if (spread?.kind === 'typeRef')
                                spread = resolveNamed(context, spread) ?? spread;
                            if (spread?.kind === 'class' && spread.instanceType.kind === 'object' && spread.instanceType.indexSignature)
                                return spread.instanceType.indexSignature;
                        }
                        return undefined;
                    })(),
                    properties: (() =>
                    {
                        const properties = new Map<string | number | Symbol, { optional: boolean; type: Type<any>; readonly: boolean }>();
                        for (const m of expression.init)
                        {
                            const sourceType = context.getType(m.source);
                            // `{ ...other, y: 2 }`: the properties of `other` come first
                            if ((m.source as { type?: string }).type === 'spread')
                            {
                                let spread = sourceType;
                                if (spread?.kind === 'typeRef')
                                    spread = resolveNamed(context, spread) ?? spread;
                                if (spread?.kind === 'class')
                                    spread = spread.instanceType;
                                if (spread?.kind === 'object')
                                    for (const [name, descriptor] of spread.properties)
                                        // names starting with `__` belong to the runtime (property hooks, internal fields): not own properties
                                        if (!(typeof name === 'string' && (name as string).startsWith('__')))
                                            properties.set(name, descriptor);
                                continue;
                            }
                            if (!sourceType)
                                context.reportRecoverableError('unable to determine type', (m.source as unknown as Located).loc);
                            // a computed key names no static property
                            if ((m as { computed?: boolean }).computed || typeof (m.member as ParameterExpression<any>).name !== 'string' && typeof (m.member as unknown as { value?: unknown }).value !== 'string')
                                continue;
                            // `get x()` / `set x(v)`: the property holds what the getter returns (`any` for a setter alone), not the function
                            const accessor = (m as { accessor?: 'get' | 'set' }).accessor;
                            if (accessor)
                            {
                                const name = (m.member as ParameterExpression<any>).name;
                                if (accessor === 'get' || !properties.has(name))
                                    properties.set(name, { optional: false, type: accessor === 'get' && sourceType?.kind === 'function' ? sourceType.returnType as Type<any> : anyType, readonly: false });
                                continue;
                            }
                            properties.set((m.member as ParameterExpression<any>).name, {
                                optional: !!sourceType && isAssignableTo(sourceType, undefinedType),
                                // `{ x: 1 }` has `x: number`, not the literal type 1
                                type: sourceType?.kind === 'literal' && !(m.source as { asConst?: boolean }).asConst ? sourceType.parent as Type<any> : sourceType ?? unknownType,
                                readonly: false
                            });
                        }
                        return properties;
                    })()
                });
            else if (expression.newType === '[')
            {
                // the elements were inferred (and their replacement nodes stored) by the loop above: inferring them again would see
                // the node an operator handed back (`x as T` is `x` retyped) without the retyping
                const distinctSubTypes: Type<any>[] = [];
                for (let subTypeIdx = 0; subTypeIdx < expression.init.length; subTypeIdx++)
                {
                    let expType = context.getType(expression.init[subTypeIdx]!.source);
                    // `[...xs, 1]`: a spread contributes the element type of `xs`
                    if ((expression.init[subTypeIdx]!.source as { type?: string }).type === 'spread' && expType?.kind === 'typeRef' && expType.typeArgs?.[0])
                    {
                        // `[...map]` spreads the `[key, value]` entries
                        const collection = templateOf(expType.base?.kind === 'class' ? expType.base.name : expType.name);
                        expType = collection === 'Map' && expType.typeArgs[1]
                            ? { kind: 'tuple', elements: [{ type: expType.typeArgs[0] }, { type: expType.typeArgs[1] }] } as Type<any>
                            : expType.typeArgs[0] as Type<any>;
                    }
                    // (the result of a generic method returning `T[]` is the specialized `Array` class itself)
                    else if ((expression.init[subTypeIdx]!.source as { type?: string }).type === 'spread' && expType?.kind === 'class' && expType.name === 'Array' && expType.appliedTypeArgs?.[0])
                        expType = expType.appliedTypeArgs[0] as Type<any>;
                    // `[1, 2]` is `number[]`: literal element types widen
                    if (expType?.kind === 'literal')
                        expType = expType.parent as Type<any>;
                    const widened = expType;
                    if (widened && !distinctSubTypes.some(existing => existing === widened || typesEqual(existing, widened) || (existing.kind === 'primitive' && widened.kind === 'primitive' && existing.name === widened.name)))
                        distinctSubTypes.push(widened);
                }
                // `[n, 4]` with `n: i32` is an `i32[]`: a number written there is of the native type of the other elements
                const native = distinctSubTypes.filter(type => isNativeElementType(type as never));
                if (native.length === 1 && distinctSubTypes.length > 1 && expression.init.every(member =>
                {
                    const memberType = context.getType(member.source);
                    if (memberType?.kind === 'literal')
                        return typeof memberType.value === 'number';
                    return !!memberType && typesEqual(memberType, native[0]!);
                }))
                    distinctSubTypes.splice(0, distinctSubTypes.length, native[0]!);
                // an array of native elements is an `i32[]` (a `TypedArray<i32>`), as the annotation is
                const typed = distinctSubTypes.length === 1 && isNativeElementType(distinctSubTypes[0] as never);

                // a pair marked as a map entry (`new Map(xs.map(x => [k, v]))`): a tuple of the two element types
                const entryElements = (expression as { entryTuple?: boolean }).entryTuple && expression.init.length === 2
                    ? expression.init.map(member => { const memberType = context.getType(member.source); return memberType?.kind === 'literal' ? memberType.parent as Type<any> : memberType; })
                    : undefined;
                const declaredTuple = (expression as DeclaredTuple).declaredTuple;
                if (declaredTuple)
                    context.setType(expression, declaredTuple);
                else if (entryElements && entryElements.every(element => element !== undefined))
                    context.setType(expression, { kind: 'tuple', elements: entryElements.map(element => ({ type: element! })) } as Type<any>);
                else
                switch (distinctSubTypes.length)
                {
                    case 0:
                        context.setType(expression, { kind: 'typeRef', name: 'never[]', base: ArrayClassType, typeArgs: [neverType] })
                        break;
                    default:
                        if (typed)
                        {
                            context.setType(expression, nativeArray(distinctSubTypes[0]!, context, walker as never));
                            break;
                        }
                        context.setType(expression, {
                            kind: 'typeRef',
                            name: 'Array',
                            base: ArrayClassType,
                            typeArgs: [distinctSubTypes.length === 1
                                ? distinctSubTypes[0]!
                                : { kind: 'union', members: distinctSubTypes }]
                        });
                        break;
                }
            }
            if (expression.newType === '{')
                Object.assign(literalThis, context.getType(expression));
            return context;
        }
    )
{ }
