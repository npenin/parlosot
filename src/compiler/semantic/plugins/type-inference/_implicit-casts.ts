import { presentType, typeAsDeclaredTuple } from './_tuple-literals.js';
import { arrayClassName, arrayStructName, templateOf } from '../../../runtime-classes.js';
import { markHeldStructurally, markIterated } from './_structural.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { anyType, ArrayClassType, isNativeElementType, unknownType } from './_types.js';
import { bindAliasParam, lookupRegisteredClass, lookupTypeAliasParams } from './_inheritance.js';
import { isJavaScriptModule } from './_javascript.js';
import { formatType } from './_type-match.js';
import { expandFunctionAlias } from './call.js';
import { declareFromAnyModule } from './_declare.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { UnaryExpression } from '../../../../parser/expressions/unary-expression.js';
import { CallExpression } from '../../../../parser/expressions/call-expression.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import type { Located } from '../../../../shared/extensions.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { findCastOperator, isAssignableTo, substituteTypeParams } from './_type-match.js';
import type { Operator, Type, TypeReference } from './_types.js';

export function resolveTypeReference<Kind>(
    type: Type<Kind> | undefined,
    context: TypeInferenceContext<Kind>,
): Type<Kind> | undefined
{
    let resolved = type;
    const seen = new Set<Type<Kind>>();
    // `Emit<string>` with `type Emit<X> = Support<'emit', X, X>`: the reference steps to `Emit` by name, which has no arguments; they
    // are kept here until the alias's body is reached, and put in place of its parameters there
    let pending: Map<string, Type<Kind>> | undefined = undefined;
    while (resolved?.kind === 'typeRef' && !seen.has(resolved))
    {
        seen.add(resolved);
        const reference = resolved as TypeReference<Kind>;
        const aliasName = reference.name ?? (reference.base?.kind === 'typeRef' ? (reference.base as TypeReference<Kind>).name : undefined);
        const aliasParams = reference.typeArgs?.length && aliasName ? lookupTypeAliasParams(aliasName) : undefined;
        if (aliasParams?.length)
        {
            const env = new Map<string, Type<Kind>>();
            aliasParams.forEach((param, index) => { if (reference.typeArgs?.[index]) bindAliasParam(env, param, reference.typeArgs[index]!); });
            pending = env;
        }
        if (reference.base)
            resolved = reference.base;
        else if (reference.modulePath && reference.name)
        {
            resolved = context.modules.get(reference.modulePath)?.output?.exports[reference.name] as Type<Kind> | undefined;
            if (!resolved)
                break;
        }
        else if (reference.name)
        {
            resolved = context.lookupVariable(reference.name)?.type;
            if (!resolved || resolved === reference)
                break;
        }
        else
            break;

        // the body of the alias the arguments were written for: a reference to it by name alone is not it yet
        const bareName = resolved.kind === 'typeRef' && !(resolved as TypeReference<Kind>).typeArgs?.length && !(resolved as TypeReference<Kind>).base;
        if (pending && !bareName && resolved.kind !== 'class')
        {
            resolved = substituteTypeParams(resolved, pending);
            pending = undefined;
        }
        if (resolved.kind === 'typeRef' && resolved.typeArgs?.length)
            resolved = context.resolveGeneric?.(resolved) ?? resolved;
    }
    return resolved;
}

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
    const element: Type<Kind> | undefined = collection !== 'Map' ? typeArgs?.[0] : typeArgs?.[0] && typeArgs[1]
        ? { kind: 'tuple', elements: [{ type: typeArgs[0] }, { type: typeArgs[1] }] } as unknown as Type<Kind> : undefined;
    // (an iterator of a collection that nothing types, `x instanceof Map ? x.values() : []`, hands out anything)
    if (!element && collection !== 'CollectionIterator' && !untyped)
        return undefined;
    const loc = (expression as { loc?: unknown }).loc;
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

/** the declared type of property `name` in an object type, a union or intersection of them, or a reference to one */
function declaredPropertyOf<Kind>(type: Type<Kind> | undefined, name: string, context: TypeInferenceContext<Kind>, depth = 0): Type<Kind> | undefined
{
    let resolved = resolveTypeReference(type, context);
    // a member of a union that this module never imported (`ImplicitOperator` inside `Operator`): the module that declares it
    if (resolved?.kind === 'typeRef' && !resolved.base && resolved.name && !resolved.modulePath)
        resolved = declareFromAnyModule(context as never, resolved.name) as Type<Kind> | undefined ?? resolved;
    if (!resolved || depth > 14)
        return undefined;
    switch (resolved.kind)
    {
        case 'object':
            return resolved.properties.get(name)?.type ?? undefined;
        case 'generic':
            return declaredPropertyOf(resolved.base, name, context, depth + 1);
        case 'intersection':
        case 'union':
            for (const member of resolved.members)
            {
                const found = declaredPropertyOf(member, name, context, depth + 1);
                if (found)
                    return found;
            }
            return undefined;
        default:
            return undefined;
    }
}

/** `any` / `unknown` */
export function isDynamic(type: Type<any>): boolean
{
    return type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
}

/** the element type of an array type */
function declaredElementOf<Kind>(type: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): Type<Kind> | undefined
{
    if (type?.kind === 'typeRef' && type.typeArgs?.length === 1 && (type.name === 'Array' || type.name?.endsWith('[]') || (type.base as { name?: string } | undefined)?.name === 'Array'))
        return type.typeArgs[0];
    const resolved = resolveTypeReference(type, context);
    if (resolved?.kind === 'class' && resolved.name === 'Array' && resolved.appliedTypeArgs?.length === 1)
        return resolved.appliedTypeArgs[0];
    return undefined;
}

/**
 * An object literal stored into a declared type (a `return`, a typed variable, an element of a typed array) keeps it: its properties are
 * stored the way that type declares them (a union is a tagged box). Literals nested in it get the declared types of their properties.
 */
/**
 * `new C()` / `new C(data)` with no type argument, stored into a declared `C<A, B>`: those are its arguments.
 * (What the class makes of them is up to its extension, see `registerHiddenConstructorArguments`.)
 */
function contextualizeInstantiation<Kind>(expression: ExpressionLite, targetType: Type<Kind>, context: TypeInferenceContext<Kind>): void
{
    const node = expression as unknown as { callExpression?: { method?: { name?: unknown; value?: unknown }; arguments?: unknown[]; typeArgs?: unknown[] }; contextualTypeArgs?: Type<Kind>[] };
    const call = node.callExpression;
    // (data handed over does not matter: what the place declares is what its readers will assume)
    if (!call || call.typeArgs?.length)
        return;
    const constructed = typeof call.method?.name === 'string' ? call.method.name : call.method?.value;
    const resolved = resolveTypeReference(targetType, context);
    const candidates: (Type<Kind> | undefined)[] = [targetType, resolved];
    for (const candidate of [targetType, resolved])
        if (candidate?.kind === 'union')
            for (const member of candidate.members)
                candidates.push(member, resolveTypeReference(member, context));
    for (const candidate of candidates)
    {
        const found = candidate as { kind?: string; name?: string; base?: { name?: string }; typeArgs?: Type<Kind>[]; appliedTypeArgs?: Type<Kind>[]; cloneTypeArgs?: Type<Kind>[] } | undefined;
        const typeArgs = found?.kind === 'typeRef' ? (found.typeArgs?.length ? found.typeArgs : (found.base as { appliedTypeArgs?: Type<Kind>[]; cloneTypeArgs?: Type<Kind>[] } | undefined)?.cloneTypeArgs)
            : found?.kind === 'class' ? (found.appliedTypeArgs ?? found.cloneTypeArgs) : undefined;
        // (a reference to a built-in class carries it as `base`, without a name of its own)
        const foundName: unknown = found?.name ?? found?.base?.name;
        if (foundName === constructed && typeArgs?.length)
        {
            node.contextualTypeArgs = typeArgs;
            return;
        }
        // the place holds a clone of the class (`Set<string>` is `Set$string`): `new Set()` there constructs that clone
        if (typeof foundName === 'string' && foundName !== constructed && templateOf(foundName) === constructed)
        {
            if (typeArgs?.length)
                node.contextualTypeArgs = typeArgs;
            if (call.method && typeof call.method.name === 'string')
                call.method.name = foundName;
            return;
        }
    }
}

/**
 * How an array type is laid out: `raw` is a `TypedArray<T>` (`i32[]`), `slots` the array class (`number[]`, `Array<i32>`).
 * `undefined` for what is not an array, or could be either.
 */
export function arrayLayoutOf(type: Type<any> | undefined, context: TypeInferenceContext<any> | undefined): { raw: boolean; element: Type<any> | undefined } | undefined
{
    let written = type as { kind?: string; name?: string; base?: { name?: string }; typeArgs?: Type<any>[]; appliedTypeArgs?: Type<any>[]; cloneTypeArgs?: Type<any>[]; members?: Type<any>[] } | undefined;
    if (written?.kind === 'union')
    {
        const present = written.members!.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
        return present.length === 1 ? arrayLayoutOf(present[0], context) : undefined;
    }
    if (written?.kind !== 'typeRef' && written?.kind !== 'class')
        return undefined;
    let name = written.base?.name ?? written.name;
    // (a name for a copy, `const Bytes = TypedArray<u8>`, or a type alias)
    if (context && written.kind === 'typeRef' && !written.base && name && templateOf(name) !== 'TypedArray' && !written.typeArgs?.length)
    {
        const resolved = resolveTypeReference(type as never, context as never) as typeof written;
        if (resolved && resolved !== written && (resolved.kind === 'typeRef' || resolved.kind === 'class'))
        {
            written = resolved;
            name = written.base?.name ?? written.name;
        }
    }
    if (!name)
        return undefined;
    if (templateOf(name) === 'TypedArray')
        return { raw: true, element: written.typeArgs?.[0] ?? written.cloneTypeArgs?.[0] ?? (lookupRegisteredClass(name) as { cloneTypeArgs?: Type<any>[] } | undefined)?.cloneTypeArgs?.[0] };
    if (name === 'Array' || name.endsWith('[]') || templateOf(name) === arrayClassName())
        return { raw: false, element: written.typeArgs?.[0] ?? written.appliedTypeArgs?.[0] };
    return undefined;
}

/** an `i32[]` and an array of slots cannot stand for each other: nothing converts between them */
export function checkArrayRepresentation<Kind>(expression: ExpressionLite, targetType: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): void
{
    const shape = expression as { type?: string; newType?: string; operator?: string };
    if (!targetType || shape.newType === '[' || shape.type === 'spread' || shape.type === 'ternary' || isJavaScriptModule(context as never))
        return;
    const sourceType = context.getType(expression);
    const source = arrayLayoutOf(sourceType as never, context);
    const target = source && arrayLayoutOf(targetType as never, context);
    if (!source || !target || source.raw === target.raw)
        return;
    // (the parameters of an array method before it is specialized: `concat(other: T[])`)
    const other = target.raw ? source.element : target.element;
    if ((other as { kind?: string } | undefined)?.kind === 'typeParam' || source.element?.kind === 'typeParam' || target.element?.kind === 'typeParam')
        return;
    const describe = (layout: { raw: boolean; element: Type<any> | undefined }) => `${layout.raw ? '' : 'Array<'}${layout.element ? formatType(layout.element).replace(/^native /, '') : 'unknown'}${layout.raw ? '[]' : '>'}`;
    context.reportRecoverableError(`Type '${describe(source)}' is not assignable to type '${describe(target)}': an array of native elements (\`i32[]\`) is a fixed-length typed array, not an Array`, (expression as Located).loc);
}

/** a literal typed as an `i32[]` that is stored as something else (`number[]`, `any`, `Iterable<i32>`) is built as an array of slots */
function retypeLiteral<Kind>(expression: ExpressionLite, targetType: Type<Kind>, context: TypeInferenceContext<Kind>): void
{
    const own = arrayLayoutOf(context.getType(expression) as never, context);
    const kind = (targetType as { kind?: string }).kind;
    if (!own?.raw || kind === 'typeParam')
        return;
    const present = kind === 'union' ? (targetType as unknown as { members: Type<any>[] }).members : [targetType as unknown as Type<any>];
    if (present.some(member => arrayLayoutOf(member, context)?.raw))
        return;
    // the slots hold what the elements are (as the literal was typed before it could be an `i32[]`); numbers where numbers are declared
    const declared = declaredElementOf(targetType, context) as { kind?: string; name?: string; members?: { kind: string; name?: string }[] } | undefined;
    const numbers = !!declared && (declared.members ?? [declared]).some(member => member.kind === 'primitive' && member.name === 'number');
    // (and `g<i32>([8, 9])`, `const a: Array<i32> = [1, 2]`: numbers written where a native element is declared are of its type)
    const native = isNativeElementType(declared as never) && (own.element as { kind?: string; name?: string } | undefined)?.kind === 'primitive' && (own.element as { name?: string }).name === 'number';
    const element = numbers || native ? declared as unknown as Type<any> : own.element;
    if (element)
        context.setType(expression, { kind: 'typeRef', name: 'Array', base: ArrayClassType, typeArgs: [element] } as unknown as Type<Kind>);
}

/** in `.tsn` a built-in (`Math`, `parseInt`) is a value where `any` / `unknown` is expected: the name is then typed `any` (emit builds it) */
function expectBuiltinValue<Kind>(expression: ExpressionLite, targetType: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): void
{
    const marked = expression as { builtinValue?: string; builtinMember?: string };
    if ((marked.builtinValue || marked.builtinMember) && targetType && (targetType === anyType || targetType === unknownType
        || targetType.kind === 'primitive' && (targetType.name === anyType.name || targetType.name === unknownType.name)))
        context.setType(expression, anyType as Type<Kind>);
}

export function contextualizeObjectLiteral<Kind>(expression: ExpressionLite | undefined, targetType: Type<Kind> | undefined, context: TypeInferenceContext<Kind>, depth = 0): void
{
    if (!expression || !targetType || depth > 4)
        return;
    expectBuiltinValue(expression, targetType, context);
    markHeldStructurally(expression, targetType, context);
    // `{ .. } as unknown as T`: the outermost cast names what the literal is stored as
    const cast = expression as { type?: string; operator?: string; left?: ExpressionLite };
    if (cast.type === 'binary' && (cast.operator === 'as' || cast.operator === 'satisfies') && cast.left)
    {
        contextualizeObjectLiteral(cast.left, targetType, context, depth + 1);
        return;
    }
    // `x ?? new Map()` / `c ? new Set() : other`: each branch is stored into the target
    const branches = expression as { type?: string; second?: ExpressionLite; third?: ExpressionLite };
    if (branches.type === 'ternary')
    {
        contextualizeObjectLiteral(branches.second, targetType, context, depth + 1);
        contextualizeObjectLiteral(branches.third, targetType, context, depth + 1);
        return;
    }
    if (cast.type === ExpressionType.Instantiate)
    {
        contextualizeInstantiation(expression, targetType, context);
        return;
    }
    const literal = expression as { newType?: string; init?: { member?: { name?: unknown; value?: unknown }; source?: ExpressionLite }[]; contextualType?: Type<Kind> };
    if (literal.newType === '{')
    {
        let target = resolveTypeReference(targetType, context);
        // `staticType: { properties: new Map<PropertyKey, any>() }`: the property's declared type (`ObjectType<K>`) is not imported by this module
        if (!target && targetType.kind === 'typeRef' && !targetType.base && targetType.name && !targetType.modulePath)
            target = declareFromAnyModule(context as never, targetType.name) as Type<Kind> | undefined;
        if (!target)
            return;
        literal.contextualType = target;
        const declaredTypes = new Map<string, Type<Kind>>();
        (literal as { declaredPropertyTypes?: Map<string, Type<Kind>> }).declaredPropertyTypes = declaredTypes;
        for (const entry of literal.init ?? [])
        {
            const key = typeof entry.member?.name === 'string' ? entry.member.name : typeof entry.member?.value === 'string' ? entry.member.value : undefined;
            // (an accessor is not the value of its property: the property's type says nothing about the function)
            if (key === undefined || (entry as { accessor?: string }).accessor || (entry as { computed?: boolean }).computed)
                continue;
            let declaredProperty = declaredPropertyOf(target, key, context);
            // an alias named in the declaring module only (`tokenType: TokenTypes`): the backend cannot look it up, so it is expanded here
            if (declaredProperty?.kind === 'typeRef' && !declaredProperty.base && declaredProperty.name && !declaredProperty.typeArgs?.length && !declaredProperty.modulePath)
            {
                const expanded = context.lookupVariable(declaredProperty.name)?.type ?? declareFromAnyModule(context as never, declaredProperty.name);
                if (expanded && (expanded.kind === 'union' || expanded.kind === 'literal' || expanded.kind === 'primitive'))
                    declaredProperty = expanded as Type<Kind>;
            }
            // an array held by an `any` object holds boxes: its readers only know the tags
            if (!declaredProperty && isDynamic(target) && (entry.source as { newType?: string } | undefined)?.newType === '[')
                declaredProperty = { kind: 'typeRef', name: 'Array', base: ArrayClassType, typeArgs: [anyType] } as unknown as Type<Kind>;
            if (declaredProperty)
                declaredTypes.set(key, declaredProperty);
            contextualizeObjectLiteral(entry.source, declaredProperty, context, depth + 1);
        }
    }
    else if (literal.newType === '[')
    {
        retypeLiteral(expression, targetType, context);
        // stored into a `u32[]` (a `TypedArray<u32>`) wherever that is (a declaration, an argument, a return, a property): the emitter builds that type
        const stored = targetType as { kind?: string; name?: string; base?: { name?: string } } | undefined;
        if (stored?.kind === 'typeRef' && templateOf(stored.base?.name ?? stored.name) === 'TypedArray')
            (literal as { typedArrayTarget?: Type<Kind> }).typedArrayTarget = targetType;
        // (a name for the class, `const Uint8Array = TypedArray<u8>`: the class it names)
        else if (stored?.kind === 'typeRef' && !stored.base && stored.name)
        {
            const aliased = context.lookupVariable(stored.name);
            const aliasedClass = aliased && !aliased.mutable ? aliased.type as { kind?: string; name?: string } : undefined;
            if (aliasedClass?.kind === 'class' && aliasedClass.name && aliasedClass.name !== stored.name && templateOf(aliasedClass.name) === 'TypedArray')
                (literal as { typedArrayTarget?: Type<Kind> }).typedArrayTarget = { kind: 'typeRef', name: aliasedClass.name } as unknown as Type<Kind>;
        }
        // `const a: any = [1, 2]` holds boxes like an `any[]` does (the literal is marked, its emitter boxes the elements)
        const element = isDynamic(targetType) ? anyType as unknown as Type<Kind> : declaredElementOf(presentType(targetType), context);
        if (element && isDynamic(element))
            (literal as { boxedElements?: boolean }).boxedElements = true;
        const positions = element ? undefined : typeAsDeclaredTuple(expression, targetType, context);
        literal.init?.forEach((entry, index) => contextualizeObjectLiteral(entry.source, element ?? positions?.[index], context, depth + 1));
    }
    else
        checkArrayRepresentation(expression, targetType, context);
}

/**
 * `const f: (x: number) => number = x => x + 1`: parameters without annotation take the types of what the arrow is stored into
 * (also for arrows held by an object or array literal). To run before the value is inferred.
 */
/**
 * `xs.filter(x => x.name)`: where a `boolean` result is expected, what the arrow returns is tested for truth (`!!value`).
 * The caller of a callback only sees a slot: natively an object or a string returned there would not read as `true`.
 */
export function coerceBooleanResult<Kind>(lambda: ExpressionLite, expected: Type<Kind> | undefined): void
{
    const isBoolean = expected?.kind === 'primitive' && expected.name === 'boolean'
        || expected?.kind === 'native' && (expected.native as unknown as { kind: string }).kind === 'i1';
    const node = lambda as unknown as { returnType?: unknown; body?: unknown; booleanResult?: boolean };
    if (!isBoolean || node.returnType || node.booleanResult)
        return;
    node.booleanResult = true;
    const visit = (statement: unknown): void =>
    {
        const found = statement as { statementKind?: string; value?: ExpressionLite & { loc?: unknown; operator?: string }; statements?: unknown[]; thenBranch?: unknown; elseBranch?: unknown; body?: unknown; cases?: { body?: unknown[] }[]; defaultCase?: unknown[]; catchBody?: unknown; finallyBody?: unknown } | undefined;
        if (!found)
            return;
        if (found.statementKind === 'return' && found.value)
        {
            const value = found.value;
            const loc = value.loc;
            const negated = Object.assign(new UnaryExpression(value, '!' as never), { loc });
            found.value = Object.assign(new UnaryExpression(negated as unknown as ExpressionLite, '!' as never), { loc }) as unknown as ExpressionLite & { loc?: unknown };
            return;
        }
        for (const child of found.statements ?? [])
            visit(child);
        for (const clause of found.cases ?? [])
            for (const child of clause.body ?? [])
                visit(child);
        for (const child of found.defaultCase ?? [])
            visit(child);
        visit(found.thenBranch);
        visit(found.elseBranch);
        visit(found.body);
        visit(found.catchBody);
        visit(found.finallyBody);
    };
    visit(node.body);
}

/**
 * `xs.sort((a, b) => a.n - b.n)` with `i32` operands: where a `number` result is expected, an arrow that returns another numeric
 * type returns a `number`. The caller of a callback reads the result as the type it expects, whatever the arrow gave.
 */
export function expectNumberResult<Kind>(lambda: ExpressionLite, expected: Type<Kind> | undefined): void
{
    const node = lambda as unknown as { returnType?: unknown; numberResult?: boolean };
    if (expected?.kind === 'primitive' && expected.name === 'number' && !node.returnType)
        node.numberResult = true;
}

export function contextualizeLambdas<Kind>(expression: ExpressionLite | undefined, targetType: Type<Kind> | undefined, context: TypeInferenceContext<Kind>, depth = 0): void
{
    if (!expression || !targetType || depth > 4)
        return;
    const node = expression as { type?: string; name?: unknown; operator?: string; left?: ExpressionLite; newType?: string; init?: { member?: { name?: unknown; value?: unknown }; source?: ExpressionLite }[]; parameters?: { declaredType?: Type<Kind>; rest?: boolean }[] };
    if (node.type === 'function-declaration')
    {
        if (typeof node.name !== 'string' || !node.name.startsWith('anonymous<'))
            return;
        // an optional callback (`hook?: (x) => y`): the function it holds
        const present = targetType.kind === 'union' ? targetType.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))) : [targetType];
        if (present.length !== 1)
            return;
        let expected: Type<Kind> | undefined = present[0];
        if (expected?.kind === 'typeRef' && !expected.base && expected.name)
            expected = (expandFunctionAlias(context as never, { name: expected.name, typeArgs: (expected.typeArgs ?? []) as never }) as Type<Kind> | undefined) ?? expected;
        expected = resolveTypeReference(expected, context);
        if (expected?.kind !== 'function')
            return;
        coerceBooleanResult(expression, expected.returnType);
        expectNumberResult(expression, expected.returnType);
        const wanted = expected.parameters;
        node.parameters?.forEach((parameter, index) =>
        {
            const type = wanted[index]?.type;
            // a parameter that learns nothing (generic, `unknown`, nothing) stays unannotated: it is then an `any`.
            // So does a `...rest`, or one facing it: what it receives is one element or the packed array, as the call decides.
            if (!parameter.declaredType && type && !parameter.rest && !(wanted[index] as { rest?: boolean }).rest && type.kind !== 'typeParam'
                && !(type.kind === 'primitive' && ['void', 'never', 'any', 'unknown'].includes(type.name)))
                parameter.declaredType = type;
        });
    }
    else if (node.newType === '{')
    {
        const target = resolveTypeReference(targetType, context);
        if (target)
            for (const entry of node.init ?? [])
            {
                const key = typeof entry.member?.name === 'string' ? entry.member.name : typeof entry.member?.value === 'string' ? entry.member.value : undefined;
                if (key !== undefined)
                    contextualizeLambdas(entry.source, declaredPropertyOf(target, key, context), context, depth + 1);
            }
    }
    else if (node.newType === '[')
    {
        // a tuple declares each position, an array all of them at once
        const resolved = resolveTypeReference(targetType, context);
        const element = declaredElementOf(targetType, context);
        node.init?.forEach((entry, index) => contextualizeLambdas(entry.source, resolved?.kind === 'tuple' ? resolved.elements[index]?.type : element, context, depth + 1));
    }
}

export function insertImplicitCast<Kind>(
    expression: ExpressionLite,
    sourceType: Type<Kind> | undefined,
    targetType: Type<Kind> | undefined,
    context: TypeInferenceContext<Kind>,
): ExpressionLite
{
    markHeldStructurally(expression, targetType, context);
    // `...xs` is the array itself: never converted to the element type of the rest parameter it goes to
    if ((expression as { type?: string }).type === 'spread')
        return expression;
    expectBuiltinValue(expression, targetType, context);
    const iterable = convertToIterable(expression, sourceType, targetType, context);
    if (iterable)
        return iterable;
    const source = resolveTypeReference(sourceType, context);
    const target = resolveTypeReference(targetType, context);
    // an object literal flowing into a declared type keeps it: its properties are stored the way that type declares them (a union is a tagged box)
    const shape = expression as { type?: string; newType?: string };
    if (target && (shape.newType === '{' || shape.newType === '[' || shape.type === ExpressionType.Instantiate || shape.type === 'ternary'))
        contextualizeObjectLiteral(expression, targetType, context);
    if (!(shape.newType === '{' || shape.newType === '['))
        checkArrayRepresentation(expression, targetType, context);
    if (!source || !target || isAssignableTo(source, target))
        return expression;
    // text made of a `number | undefined` says `undefined`: casting it as the number would lose that. The value itself is
    // turned into text where the string is built
    if (source.kind === 'union' && (target.kind === 'primitive' && target.name === 'string' || target.kind === 'class' && target.name === 'String')
        && source.members.some(member => member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))
        // (only these: a `string | undefined` still needs its cast to what `puts` takes)
        && source.members.some(member => member.kind === 'primitive' && (member.name === 'number' || member.name === 'boolean')))
        return expression;

    // a `string | undefined` (`puts(names.pop())`) is converted as the string it holds
    const present = source.kind === 'union' ? source.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))) : [];
    const held = present.length === 1 ? resolveTypeReference(present[0], context) : undefined;
    const operator = findCastOperator(source, target) ?? (held ? findCastOperator(held, target) : undefined);
    if (!operator)
        return expression;

    const specializedOperator = context.resolveGeneric?.(operator, expression) ?? operator;
    const castExpression = new UnaryExpression(expression, '<>') as Located & UnaryExpression & {
        overloads?: Operator<Kind, ExpressionLite>[];
    };
    castExpression.loc = (expression as Located).loc;
    castExpression.overloads = [specializedOperator];
    context.setType(castExpression, specializedOperator.returnType);
    return castExpression;
}
