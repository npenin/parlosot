import { CallExpression } from '../../../parser/expressions/call-expression.js';
import { ConstantExpression } from '../../../parser/expressions/constant-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { arrayStructName, templateOf } from '../../runtime-classes.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { arrayLayoutOf, resolveTypeReference } from '../../semantic/plugins/type-inference/_implicit-casts.js';
import { markIterated } from '../../semantic/plugins/type-inference/_structural.js';
import { anyType, ArrayClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { iterationCall } from './any-iteration-type.js';
import { hasRuntimeWalk } from './any-spread.js';

/**
 * A `Set` / `Map` flowing into an `Iterable<T>` parameter: `Iterable<T>` is an `Array<T>` (arrays, Sets and Maps are native), so the collection is
 * handed over as its `values()` / `entries()` (`x?.values()` when it may be absent).
 */
export function convertToIterable<Kind>(
    expression: ExpressionLite,
    sourceType: Type<Kind> | undefined,
    targetType: Type<Kind> | undefined,
    context: TypeInferenceContext<Kind>,
    infer?: (node: ExpressionLite) => ExpressionLite | undefined,
): ExpressionLite | undefined
{
    const withoutAbsent = (type: Type<Kind> | undefined): Type<Kind> | undefined =>
    {
        if (type?.kind !== 'union')
            return type;
        const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
        return present.length === 1 ? present[0] : type;
    };
    const target = withoutAbsent(targetType);
    const iterableTarget = target?.kind === 'typeRef' && target.base?.kind === 'generic' && (target.base as { name?: string }).name === 'Iterable';
    // an iterator is not an array: what TypeScript accepts where an array is written here (`new Set(map.keys())`) is an `Iterable` there
    const arrayTarget = target?.kind === 'typeRef' && target.name === 'Array' && collectionNameOf(withoutAbsent(sourceType)) === 'CollectionIterator';
    if (!iterableTarget && !arrayTarget)
        return undefined;
    return markIterated(collectionAsArray(expression, sourceType, context, infer), sourceType, target, context);
}

/** `Map`, `Set` or `CollectionIterator`, as a type names it */
function collectionNameOf<Kind>(type: Type<Kind> | undefined): string
{
    return templateOf(type?.kind === 'class' ? type.name : type?.kind === 'typeRef' ? (type.base?.kind === 'class' ? type.base.name : type.name ?? '') : '');
}

/**
 * `c ? map.values() : []`, `c ? set.values() : items`: TypeScript allows of the result only what an iterator and an array share, so the
 * iterator branch is walked into its array. `undefined` when `branch` is no iterator, or `other` is no array.
 */
export function iteratorBesideArray<Kind>(branch: ExpressionLite, other: ExpressionLite, context: TypeInferenceContext<Kind>,
    infer: (node: ExpressionLite) => ExpressionLite | undefined): ExpressionLite | undefined
{
    const present = (node: ExpressionLite): Type<Kind> | undefined =>
    {
        const type = context.getType(node);
        const members = type?.kind === 'union' ? type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))) : undefined;
        return members?.length === 1 ? members[0] : type;
    };
    if (collectionNameOf(present(branch)) !== 'CollectionIterator')
        return undefined;
    // an array, a choice of arrays, or `any` (`Array.isArray(x) ? x : []`): what reads as an array
    const readsAsArray = (type: Type<Kind> | undefined): boolean =>
    {
        if (type?.kind === 'union')
            return type.members.every(member => member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null' || member.name === 'never') || readsAsArray(member));
        if (type?.kind === 'tuple' || type?.kind === 'primitive' && type.name === 'any')
            return true;
        // (`string[]` is a reference named after what it holds, to the array class)
        const names = type?.kind === 'class' ? [type.name] : type?.kind === 'typeRef' ? [type.name, (type.base as { name?: string } | undefined)?.name] : [];
        return names.some(name => !!name && (templateOf(name) === 'Array' || `class.${templateOf(name)}` === arrayStructName()));
    };
    return readsAsArray(present(other)) ? collectionAsArray(branch, context.getType(branch), context, infer) : undefined;
}

/** `...set` / `...map` in an array literal: the collection as its `values()` / `entries()` (an array) */
export function collectionAsArray<Kind>(
    expression: ExpressionLite,
    sourceType: Type<Kind> | undefined,
    context: TypeInferenceContext<Kind>,
    infer?: (node: ExpressionLite) => ExpressionLite | undefined,
    /** also a collection whose element types nothing says (`x instanceof Map` of an `unknown`): the caller takes anything */
    untyped = false,
): ExpressionLite | undefined
{
    // `c ? set : list`: the union says nothing, each branch is handed over as an array
    const branches = expression as unknown as { type?: string; second?: ExpressionLite; third?: ExpressionLite };
    if (branches.type === 'ternary')
    {
        let converted: ExpressionLite | undefined;
        for (const side of ['second', 'third'] as const)
        {
            const branch = branches[side]!;
            const replaced = collectionAsArray(branch, context.getType(branch), context, infer, untyped);
            if (replaced)
                converted = branches[side] = replaced;
        }
        if (!converted)
            return undefined;
        context.setType(expression, context.getType(converted)!);
        return expression;
    }
    const withoutAbsent = (type: Type<Kind> | undefined): Type<Kind> | undefined =>
    {
        if (type?.kind !== 'union')
            return type;
        const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
        return present.length === 1 ? present[0] : type;
    };
    let source = withoutAbsent(sourceType);
    // a type alias (`type Table = Map<K, V>`), or a clone named without its class (`Map$String$Number` in a parameter's
    // type): what it stands for holds the type arguments
    if (source?.kind === 'typeRef' && !source.base && !source.typeArgs?.length && source.name)
        source = withoutAbsent(resolveTypeReference(source, context));
    // an `i32[]` hands out an array of its own, as a collection does
    const layout = arrayLayoutOf(source as Type<any> | undefined, context as TypeInferenceContext<any>);
    if (layout?.raw)
    {
        const loc = (expression as { loc?: unknown }).loc;
        const values = Object.assign(new CallExpression(expression as never, Object.assign(new ConstantExpression('values'), { loc }) as never, [], withoutAbsent(sourceType) !== sourceType), { loc, compilerCall: true });
        const inferred = infer?.(values as unknown as ExpressionLite);
        if (inferred)
            return inferred;
        context.setType(values as unknown as ExpressionLite, { kind: 'typeRef', name: 'Array', typeArgs: [layout.element] } as unknown as Type<Kind>);
        return values as unknown as ExpressionLite;
    }
    const collection = collectionNameOf(source);
    if (collection !== 'Set' && collection !== 'Map' && collection !== 'CollectionIterator')
        return undefined;
    const typeArgs = source?.kind === 'class' ? (source.appliedTypeArgs ?? source.cloneTypeArgs) : source?.kind === 'typeRef' ? (source.typeArgs?.length ? source.typeArgs : source.base?.kind === 'class' ? source.base.cloneTypeArgs : undefined) : undefined;
    const written: Type<Kind> | undefined = collection !== 'Map' ? typeArgs?.[0] : typeArgs?.[0] && typeArgs[1]
        ? { kind: 'tuple', elements: [{ type: typeArgs[0] }, { type: typeArgs[1] }] } as unknown as Type<Kind> : undefined;
    // (a type parameter of the class itself, or what the runtime gives of a value it only knows as an `any`: nothing says what is held)
    const isUnsaid = typeArgs?.some(argument => argument.kind === 'typeParam') || collection === 'CollectionIterator' && written?.kind === 'primitive' && (written.name === 'any' || written.name === 'unknown');
    const element = isUnsaid ? undefined : written;
    // (an iterator of a collection that nothing types, `x instanceof Map ? x.values() : []`, hands out anything)
    if (!element && collection !== 'CollectionIterator' && !untyped)
        return undefined;
    const loc = (expression as { loc?: unknown }).loc;
    // (nothing types what it holds: the runtime walks it)
    if (!element && infer && hasRuntimeWalk(context as TypeInferenceContext<any>))
    {
        const walked = infer(iterationCall('elements', expression, loc) as ExpressionLite) ?? expression;
        context.setType(walked, { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [anyType] } as unknown as Type<Kind>);
        return walked;
    }
    const absent = withoutAbsent(sourceType) !== sourceType;
    const call = Object.assign(new CallExpression(expression as never, Object.assign(new ConstantExpression('__iterator'), { loc }) as never, [], absent), { loc, compilerCall: true });
    // fully inferred when the caller can (the node is then like one the parser wrote); typed by hand otherwise
    const inferred = infer?.(call as unknown as ExpressionLite);
    // (an iterator of an untyped element reads as `any` as a whole, which would hide that it is now an array)
    const typed = inferred && context.getType(inferred);
    if (inferred && !(typed?.kind === 'primitive' && typed.name === 'any'))
        return inferred;
    if (inferred)
    {
        context.setType(inferred, { kind: 'typeRef', name: 'Array', typeArgs: [{ kind: 'primitive', name: 'any' }] } as unknown as Type<Kind>);
        return inferred;
    }
    context.setType(call as unknown as ExpressionLite, { kind: 'typeRef', name: 'Array', typeArgs: [element ?? { kind: 'primitive', name: 'any' }] } as unknown as Type<Kind>);
    return call as unknown as ExpressionLite;
}
