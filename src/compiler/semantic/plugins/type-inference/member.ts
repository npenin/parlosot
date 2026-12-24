import { arrayClassName, builtinValueOf, templateOf } from '../../../runtime-classes.js';
import { chainHasOptional } from '../../../llvm/plugins/parser/optional-chain.js';
import { narrowKeyOf } from '../../../plugins/serialize/index.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { MemberExpression } from '../../../../parser/expressions/member-expression.js';

import type { TypeInferenceContext, TypeInferenceAnalyzer } from '../type-inference.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { isClassValue, classValueOf, anyType, arrayElementOf, numberType, stringType, unknownType, type ClassType, type Type, type TypeReference, undefinedType } from './_types.js';
import { formatType, isAssignableTo, isImplicitlyConvertible, substituteTypeParams, unionOf } from './_type-match.js';
import { bindAliasParam, isAliasParamName, isBoxedTypeParamName, isTypeParamName, OBJECT_SUFFIX, lookupObjectConstraint, lookupRegisteredClass, lookupTypeAliasParams, resolveClassType } from './_inheritance.js';
import { declareFromAnyModule } from './_declare.js';
import type { SourceSpan } from '../../../../parser/types.js';
import { ArrayClassType, BuiltInTypes, StringClassType, RegExpClassType, enclosingClassVariable } from './_types.js'
import type { ConstantExpression } from '../../../../parser/expressions/index.js';
import { ParameterExpression } from '../../../../parser/expressions/index.js';
import { resolveIndexedAccess } from './interface.js';
import { isGlobalName, isJavaScriptModule } from './_javascript.js';
import { exportOfModule } from './_declare.js';

// a name this module does not import (a type reached through another module's signature): built from the module that declares it, else the compilation's
// own record of the class (`TypedArray$u8`, the type of `text.buffer`, in a file that never uses `Uint8Array`); to index it, a class that declares an index
function declaredElsewhere(context: TypeInferenceContext<any>, reference: { name?: string; typeArgs?: unknown[] | undefined }, indexed = false): Type<any> | undefined
{
    const recorded = reference.typeArgs?.length ? undefined : lookupRegisteredClass(reference.name!);
    return declareFromAnyModule(context as never, reference.name!) ?? (indexed && !recorded?.instanceType.indexSignature ? undefined : recorded);
}

/** the value type an index signature gives a member: a mapped type over `can_${P}` only covers the names that start with `can_` */
/** a type argument written as a built-in name (`i32` in `Array<i32>`) is that type, as the operators know it */
function builtin(type: Type<any>): Type<any>
{
    if (type.kind === 'typeRef' && !type.base && type.name !== undefined && !type.typeArgs?.length)
    {
        const found = (BuiltInTypes as unknown as Record<string, Type<any> | undefined>)[type.name];
        if (found?.kind === 'native')
            return found;
    }
    return type;
}

/**
 * what indexing a native class gives, when it declares a numeric index (`[index: number]: T;`, `TypedArray<T>`): a native array, whose index
 * is an unsigned integer or a number and which cannot grow. A copy made for a `T` has its argument written in; the generic class applied to
 * its arguments (`TypedArray<u8>` before it is copied) reads it from them.
 */
function typedArrayElement(type: Type<any>): Type<any> | undefined
{
    if (type.kind !== 'class' || !(type as { native?: unknown }).native || type.instanceType.kind !== 'object')
        return undefined;
    const signature = type.instanceType.indexSignature;
    if (!signature || !isNumericKey(signature.keyType))
        return undefined;
    const value = signature.valueType;
    const parameterName = value.kind === 'typeParam' ? value.name : value.kind === 'typeRef' && !value.base && !value.typeArgs?.length ? value.name : undefined;
    const parameters = (type.typeParams ?? []) as { name: string }[];
    const position = parameterName === undefined ? -1 : parameters.findIndex(parameter => parameter.name === parameterName);
    if (position >= 0)
        return ((type as { cloneTypeArgs?: Type<any>[] }).cloneTypeArgs ?? type.appliedTypeArgs)?.[position];
    return builtin(value);
}

/** whether an index signature's key is a number (`[index: number]`) */
function isNumericKey(key: Type<any>): boolean
{
    return key.kind === 'primitive' && key.name === 'number' || key.kind === 'typeRef' && key.name === 'number';
}

/** what indexing gives on a `TypedArray<T>`, or on the runtime class behind `Array` written out with its element (`ECMAScriptArray<u32>`) */
/** the element type of `Array<T>` / `ECMAScriptArray<T>` as declared (the array class is not copied per element type: its type argument is read off the reference) */
function declaredArrayElement(type: Type<any>): Type<any> | undefined
{
    if (type.kind !== 'typeRef' || type.typeArgs?.length !== 1)
        return undefined;
    const name = type.base ? (type.base as { name?: unknown }).name : type.name;
    return name === 'Array' || name === arrayClassName() ? builtin(type.typeArgs[0]!) : undefined;
}

function indexedElement(type: Type<any>): Type<any> | undefined
{
    if (type.kind === 'class' && templateOf(type.name as string) === arrayClassName())
        return ((type as { cloneTypeArgs?: Type<any>[] }).cloneTypeArgs ?? type.appliedTypeArgs)?.[0];
    return typedArrayElement(type);
}

/** what a native array is indexed by: an unsigned integer (`u8`, `u16`, `u32`) or a `number`, which is unboxed to one; anything else (`any` included) needs an explicit cast */
function isNativeIndex(type: Type<any> | undefined): boolean
{
    if (!type)
        return false;
    if (type.kind === 'native')
        return ['u8', 'u16', 'u32'].includes((type.native as { kind?: string } | undefined)?.kind ?? '');
    if (type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown'))
        return false;
    return isAssignableTo(type, numberType);
}

/** the class (`type` or one of its bases) that declares `member` private (`restricted` = 'private') or protected, if one does */
function restrictedOwner(context: TypeInferenceContext<Type<any>>, type: ClassType<any>, member: string, restricted: string): ClassType<any> | undefined
{
    let current: Type<any> | undefined = type;
    while (current)
    {
        const cls: ClassType<any> | undefined = resolveClassType(context, current);
        if (!cls)
            return undefined;
        const names = restricted === 'private' ? cls.privateMembers : cls.protectedMembers;
        if (names?.has(member))
            return cls;
        current = cls.superClass;
    }
    return undefined;
}

/** whether `type` is the class named `name` (or a copy made of it for a type argument: `TypedArray$u32` for `TypedArray`), or derives from it */
function derivesFrom(context: TypeInferenceContext<Type<any>>, type: Type<any> | undefined, name: string): boolean
{
    let current: Type<any> | undefined = type;
    while (current)
    {
        const cls: ClassType<any> | undefined = resolveClassType(context, current);
        const currentName = cls ? cls.name : current.kind === 'typeRef' ? current.name : undefined;
        if (currentName !== undefined && templateOf(currentName) === templateOf(name))
            return true;
        current = cls?.superClass;
    }
    return false;
}

/** the class whose method (static or not) or constructor the code being inferred is in */
function enclosingClass(context: TypeInferenceContext<Type<any>>): Type<any> | undefined
{
    // (the copy made of a generic method for its type arguments is a function that registers it too, typed by the class name)
    return context.lookupVariable(enclosingClassVariable)?.type;
}

/** whether the code being inferred is in a method (static or not) or the constructor of `owner` itself */
function insideClass(context: TypeInferenceContext<Type<any>>, owner: ClassType<any>): boolean
{
    const declared = enclosingClass(context);
    const self = resolveClassType(context, declared);
    const name = self ? self.name : declared?.kind === 'typeRef' ? declared.name : undefined;
    return name !== undefined && templateOf(name) === templateOf(owner.name);
}

/**
 * whether the code being inferred may use a member `owner` declares protected, on `receiver`: it is in `owner` or a class derived from it,
 * and an instance member is reached through `super` or an instance of that class (or of one derived from it), as TypeScript has it
 */
function mayUseProtected(context: TypeInferenceContext<Type<any>>, owner: ClassType<any>, receiver: ClassType<any>, anyReceiver: boolean): boolean
{
    const declared = enclosingClass(context);
    if (!derivesFrom(context, declared, owner.name))
        return false;
    if (anyReceiver)
        return true;
    const self = resolveClassType(context, declared);
    const name = self ? self.name : declared?.kind === 'typeRef' ? declared.name : undefined;
    return name !== undefined && derivesFrom(context, receiver, name);
}

/** an opaque handle (`FILE`, `Pointer`) has no members and no elements: says so, and returns true */
function refuseOpaque(context: TypeInferenceContext<Type<any>>, type: Type<any>, loc: SourceSpan): boolean
{
    // (an annotation still written by name, `a: Pointer`: what the module binds it to)
    let named = type.kind === 'typeRef' && !type.base && type.name ? context.lookupVariable(type.name)?.type : undefined;
    // (imported: what its module exports)
    if (named?.kind === 'typeRef' && named.modulePath)
        named = context.modules.get(named.modulePath)?.output?.exports[named.name!] ?? named;
    const handle = ((named ?? type) as { opaque?: string }).opaque;
    if (!handle)
        return false;
    context.reportRecoverableError(handle === 'Pointer' ? 'a Pointer is read through a view: slice(Int32Array, pointer, length)' : `a ${handle} is a handle: it is only passed back to C`, loc);
    return true;
}

function indexedValue(signature: { valueType: Type<any>; keyPrefix?: string } | undefined, member: string | number | symbol | Symbol): Type<any> | undefined
{
    if (!signature)
        return undefined;
    if (signature.keyPrefix !== undefined)
    {
        if (typeof member !== 'string')
            return undefined;
        if (!(member as string).startsWith(signature.keyPrefix))
            return undefined;
    }
    return signature.valueType;
}

/** what `p[i]` reads from a raw pointer: the pointee, a byte being unsigned (`ptr` is `i8*`) so it widens without a sign */
function pointeeType(pointee: { kind: string }): Type<any>
{
    if (pointee.kind === 'struct' || pointee.kind === 'ptr' || pointee.kind === 'jsvalue')
        return anyType;
    return { kind: 'native', native: { kind: pointee.kind === 'i8' ? 'u8' : pointee.kind } } as Type<any>;
}

/** whether indexing reads a character: a string, or one that may be absent (`s?.[0]` on `string | undefined`) */
function isStringSource(type: Type<any>): boolean
{
    if (type.kind === 'union')
    {
        const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
        return present.length > 0 && present.every(isStringSource);
    }
    return type.kind === 'primitive' && type.name === 'string' || type.kind === 'class' && type.name === 'String'
        || type.kind === 'literal' && type.parent.kind === 'primitive' && type.parent.name === 'string';
}

/** `toString(): string`, the result written as the primitive or as the `String` class */
function isPlainToString(type: Type<any> | undefined): boolean
{
    if (type?.kind !== 'function' || type.parameters.length)
        return false;
    const result = type.returnType as { kind?: string; name?: string } | undefined;
    return result?.kind === 'primitive' && result.name === 'string'
        || (result?.kind === 'class' || result?.kind === 'typeRef') && result.name === 'String';
}

/** what `x.constructor` is: a function value (the class that made `x`), which has its class's `name` */
const constructorType: Type<any> = { kind: 'function', parameters: [], returnType: anyType };

export class TypeInferenceMemberExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<Type<any>>, LocatedASTNode, Located & MemberExpression<any, any, any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: ExpressionLite | Statement): expression is Located & MemberExpression<any, any, any>
        {
            return 'type' in expression && expression.type === ExpressionType.MemberExpression;
        },
        function (
            expression: Located & MemberExpression<any, any, any>,
            context: TypeInferenceContext<Type<any>>,
            walker: TypeInferenceAnalyzer<any>
        ): PipelineRunResult<Located & MemberExpression<any, any, any>>
        {
            const marks = expression as { builtinMember?: string; builtinRead?: string };
            if (marks.builtinMember)
            {
                if (!isGlobalName(context, marks.builtinMember))
                    delete marks.builtinMember;
                // (in `.js` the built-in's value is read, so what it gives is `any`; `.tsn` keeps the function the name stands for)
                else if (isJavaScriptModule(context))
                {
                    context.setType(expression, anyType);
                    return context.pass(expression as never) as any;
                }
            }
            let previous = expression.source as ExpressionLite as Located & ExpressionLite | undefined;
            // `ns.name` on a namespace import: the aliased import `ns.name`
            const namespaced = namespaceMember(expression.source as ExpressionLite, expression.member as ExpressionLite, context);
            if (namespaced)
            {
                const node = Object.assign(new ParameterExpression(namespaced), { loc: expression.loc });
                const result = walker.inferType(node as LocatedASTNode, context, walker);
                augmentResults(context, result);
                return context.pass((result.output ?? node) as any) as any;
            }
            // `Array.isArray` as a value: `Array` is no name of the global types (that would change how `Array<T>` reads)
            const builtIn = expression.source as { type?: string; name?: unknown } | undefined;
            const isArrayStatic = builtIn?.type === ExpressionType.ParameterExpression && builtIn.name === 'Array' && !context.lookupVariable('Array');
            if (isArrayStatic)
                context.setType(expression.source as ExpressionLite, ArrayClassType as never);
            if (previous && !isArrayStatic)
            {
                const sourceResult = walker.inferType(expression.source as ExpressionLite as LocatedASTNode, context, walker)
                augmentResults(context, sourceResult);
                if (sourceResult.success)
                {
                    previous = (sourceResult.output ?? expression.source) as Located & ExpressionLite | undefined;
                    // an operator with a `replace` (`(x as T)`) hands back a new node: it owns the type
                    if (previous && previous !== (expression.source as unknown))
                        (expression as { source: unknown }).source = previous;
                }
            }
            const memberResult = walker.inferType(expression.member as ExpressionLite as LocatedASTNode, context, walker, previous);
            augmentResults(context, memberResult);
            // an index such as `(i + 1) as u32` may be replaced by a new node: keep it and read its type
            if (memberResult.success && memberResult.output && memberResult.output !== (expression.member as unknown))
                (expression as { member: unknown }).member = memberResult.output;

            if (!expression.source)
                return context.reportUnrecoverableError('no source is defined', expression.loc);

            let sourceType = context.getType(expression.source);
            if (!sourceType)
                return context.reportUnrecoverableError('source type is not defined', expression.loc);

            switch (expression.member.type)
            {
                case ExpressionType.ConstantExpression: {
                    // `s[0]` on a string
                    if (typeof (expression.member as ConstantExpression<unknown>).value === 'number' && isStringSource(sourceType))
                    {
                        context.setType(expression, stringType);
                        break;
                    }
                    // `t[0]` on a tuple: the type of that element
                    if (typeof (expression.member as ConstantExpression<unknown>).value === 'number' && sourceType.kind === 'tuple')
                    {
                        const element = sourceType.elements[(expression.member as ConstantExpression<number>).value];
                        if (!element)
                            return context.reportRecoverableError('Tuple index out of range', expression.loc);
                        context.setType(expression, element.type as Type<any>);
                        break;
                    }
                    // `x.constructor` in `.js`, on a value no class of the program made: a built-in's value
                    if (marks.builtinRead && isJavaScriptModule(context) && (['array', 'tuple', 'primitive', 'literal', 'function'].includes(sourceType.kind)
                        || (sourceType.kind === 'class' || sourceType.kind === 'typeRef') && (!!builtinValueOf(sourceType.name!) || sourceType.name === arrayClassName() || !!arrayElementOf(sourceType))))
                    {
                        context.setType(expression, anyType);
                        break;
                    }
                    const sourceNameValue = (expression.source as { name?: unknown }).name;
                    const sourceName = typeof sourceNameValue === 'string' ? sourceNameValue : undefined;
                    const className = sourceType.kind === 'class' || sourceType.kind === 'typeRef'
                        ? sourceType.name
                        : undefined;
                    const isStaticAccess = sourceName !== undefined
                        && (sourceName === className || sourceName === `#${className}` || isClassValue(sourceType));
                    const expMemberType = memberTypeOf(
                        sourceType,
                        (expression.member as ConstantExpression<string>).value,
                        context,
                        expression.loc,
                        isStaticAccess,
                        sourceName === 'super',
                    );
                    if (expMemberType)
                        context.setType(expression, expMemberType)
                    else
                        context.reportRecoverableError('Could not determine type of ' + expression);
                }
                    break;
                default:
                    // `s[i]` on a string is the one-character string
                    if (isStringSource(sourceType))
                    {
                        context.setType(expression, stringType);
                        break;
                    }
                    // `o[key]` with a runtime key on an object type: the index signature's value, else `any`
                    if (sourceType.kind === 'object')
                    {
                        context.setType(expression, (sourceType.kind === 'object' ? sourceType.indexSignature?.valueType : undefined) ?? anyType);
                        break;
                    }
                    // a named alias / interface (`Mods`) without a base: the type registered under that name
                    if (sourceType.kind === 'typeRef' && !sourceType.base && sourceType.name)
                    {
                        // a name this module does not import (a type reached through another module's signature): read from the module that declares it
                        const named = context.lookupVariable(sourceType.name)?.type ?? declaredElsewhere(context, sourceType, true);
                        if (named && named.kind !== 'typeRef')
                        {
                            const typeArgs = sourceType.typeArgs;
                            // `Record<string, V>`: the generic alias applied to its arguments
                            sourceType = named.kind === 'generic' && typeArgs?.length && named.base
                                ? substituteTypeParams(named.base, new Map(named.typeParams.map((param, i) => [(param as { name: string }).name, typeArgs[i] ?? anyType] as const)))
                                : named;
                        }
                    }
                    if (sourceType.kind === 'object')
                    {
                        context.setType(expression, sourceType.indexSignature?.valueType ?? anyType);
                        break;
                    }
                    // `Array<T>` / `ECMAScriptArray<T>`, with or without a base (`filter` / `map` give one without): the element type
                    const declaredElement = declaredArrayElement(sourceType);
                    if (declaredElement)
                    {
                        context.setType(expression, declaredElement);
                        break;
                    }
                    // a specialized array class (`Array<number>` from a generic method) remembers its element type
                    if (sourceType.kind === 'class' && sourceType.name === 'Array' && sourceType.appliedTypeArgs?.length === 1)
                    {
                        context.setType(expression, builtin(sourceType.appliedTypeArgs[0]!));
                        break;
                    }
                    if (sourceType.kind == 'typeRef' && sourceType.base)
                    {
                        // an application of a generic alias to an object type (`Record<string, V>`, as the return type of a function without annotation): the object with its parameters bound
                        const applied = (sourceType.typeArgs?.length ? sourceType.typeArgs : (sourceType as { typeParams?: Type<any>[] }).typeParams) as Type<any>[] | undefined;
                        const genericBase = sourceType.base;
                        if (genericBase?.kind === 'generic' && genericBase.base?.kind === 'object' && applied?.length)
                            sourceType = substituteTypeParams(genericBase.base, new Map(genericBase.typeParams.map((param, i) => [(param as { name: string }).name, applied[i] ?? anyType] as const)));
                    }
                    if (sourceType.kind == 'typeRef' && sourceType.base)
                    {
                        const typeArgs = sourceType.typeArgs;
                        sourceType = resolveGenericOf(context, sourceType.base!, typeArgs);
                        // the specialization of `Array` remembers its element type
                        if (sourceType.kind === 'class' && (sourceType.name === 'Array' || sourceType.name === arrayClassName()) && (sourceType.appliedTypeArgs?.length ?? typeArgs?.length) === 1)
                        {
                            context.setType(expression, builtin(sourceType.appliedTypeArgs?.[0] ?? typeArgs![0]!));
                            break;
                        }
                    }

                    if (refuseOpaque(context, sourceType, expression.loc))
                        break;
                    // `TypedArray<T>` (and each copy made for a `T`) is indexed by the element type it was made for
                    const typedElement = indexedElement(sourceType);
                    if (typedElement)
                    {
                        if (typedArrayElement(sourceType) && !isNativeIndex(context.getType(expression.member)))
                        {
                            const indexType = context.getType(expression.member);
                            context.reportUnrecoverableError(`a native array is indexed by u8, u16, u32 or number, not ${indexType ? formatType(indexType) : 'this'}`, expression.loc);
                            break;
                        }
                        context.setType(expression, typedElement);
                        break;
                    }
                    if (sourceType.kind === 'class')
                    {
                        let current: ClassType<any> = sourceType as ClassType<any>;
                        const memberType = context.getType(expression.member)!;
                        do
                        {
                            // if (current.instanceType.kind === 'typeRef')
                            //     throw new Error('Not Implemented')
                            if (current.instanceType.indexSignature)
                            {
                                if (isAssignableTo(current.instanceType.indexSignature.keyType, memberType) ||
                                    isAssignableTo(memberType, current.instanceType.indexSignature.keyType) ||
                                    isImplicitlyConvertible(current.instanceType.indexSignature.keyType, memberType)
                                )
                                {
                                    // (a generic class says which element it holds through its type arguments: `TypedArray<u32>`)
                                    const elementArgs = current.appliedTypeArgs;
                                    const valueType = current.instanceType.indexSignature.valueType;
                                    context.setType(expression, elementArgs?.length && current.typeParams?.length
                                        ? substituteTypeParams(valueType, new Map(current.typeParams.map((param, i) => [(param as { name: string }).name, elementArgs[i] ?? anyType] as const)))
                                        : valueType);
                                    break;
                                }
                            }

                            if (!current.superClass)
                            {
                                context.reportUnrecoverableError('Cannot set type', expression.loc);
                                break;
                            }

                            current = current.superClass as ClassType<any>;
                        }
                        while (true);
                    }
                    // an object with an index signature (`Record<string, V>`, `{ [k: string]: V }`): its value type
                    else if (sourceType.kind === 'object')
                        context.setType(expression, sourceType.indexSignature?.valueType ?? anyType);
                    else if (sourceType.kind === 'native'
                        && typeof sourceType.native === 'object'
                        && sourceType.native !== null
                        && 'to' in sourceType.native)
                    {
                        context.setType(expression, pointeeType((sourceType.native as { to: { kind: string } }).to));
                    }
                    else if (sourceType.kind === 'primitive' && (sourceType.name === 'any' || sourceType.name === 'unknown')
                        || sourceType.kind === 'typeParam' || sourceType.kind === 'typeRef' || sourceType.kind === 'intersection' || sourceType.kind === 'union')
                        // nothing is known statically about an index into this: anything goes
                        context.setType(expression, anyType);
                    else
                        context.reportUnrecoverableError(`Cannot set type (indexing a ${sourceType.kind})`, expression.loc);
                    break;
            }
            // `a?.length` may be `undefined`: a number or a boolean can only say so if its type does (it is then held boxed)
            const read = chainHasOptional(expression) ? context.getType(expression) : undefined;
            if (read?.kind === 'primitive' && (read.name === 'number' || read.name === 'boolean'))
                context.setType(expression, { kind: 'union', members: [read, undefinedType] } as Type<any>);
            // `if (a.b.kind === 'x') a.b.name`: a member path that a check narrowed has the narrowed type (facts are registered under the path)
            const narrowKey = narrowKeyOf(expression as unknown as ExpressionLite);
            if (typeof narrowKey === 'string' && narrowKey.includes('.'))
            {
                const narrowed = context.lookupVariable(narrowKey)?.type;
                if (narrowed)
                    context.setType(expression, narrowed);
            }
            return context;
        })
{
    /** the type of `member` in `type` (objects, classes, aliases, intersections, unions of those), or undefined; reports nothing */
    /**
     * The type a narrowing key stands for: a variable (`a`) or a member path (`a.b.c`, each segment looked up quietly in the type of the one before).
     * Facts are keyed by such paths, and `a.b.kind === 'x'` narrows `a.b`.
     */
    public static lookupKeyType(key: string, context: TypeInferenceContext<any>): Type<any> | undefined
    {
        const direct = context.lookupVariable(key)?.type;
        if (direct)
            return direct;
        const parts = key.split('.');
        let current: Type<any> | undefined = context.lookupVariable(parts[0]!)?.type;
        for (const part of parts.slice(1))
        {
            if (!current)
                return undefined;
            current = TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly(current, part, context, 0);
        }
        return current;
    }

    public static findMemberQuietly(type: Type<any>, member: string | number | symbol | Symbol, context: TypeInferenceContext<any>, depth: number, explicitOnly = false): Type<any> | undefined
    {
        if (depth > 8)
            return undefined;
        switch (type.kind)
        {
            case 'object':
                return type.properties.get(member as string)?.type ?? (explicitOnly ? undefined : indexedValue(type.indexSignature, member));
            case 'class':
            {
                let current: ClassType<any> | undefined = type as ClassType<any>;
                while (current)
                {
                    const found = current.instanceType.properties.get(member as string);
                    if (found)
                        return found.type;
                    const parent = current.superClass as Type<any> | undefined;
                    current = parent && parent.kind === 'class' ? parent as ClassType<any> : undefined;
                }
                return undefined;
            }
            case 'typeRef': {
                let resolved: Type<any> | undefined = type.base ?? (type.modulePath
                    ? context.modules.get(type.modulePath)?.output?.exports[type.name!]
                    : type.name ? context.lookupVariable(type.name)?.type : undefined);
                // `Result<Node>`: a generic interface applied to its arguments has its members with the parameters bound
                if (resolved && type.typeArgs?.length)
                {
                    const ownerName = type.name ?? (type.base?.kind === 'typeRef' ? type.base.name : undefined);
                    const params = ownerName ? lookupTypeAliasParams(ownerName) : undefined;
                    let declared: Type<any> | undefined = resolved.kind === 'typeRef' && !resolved.base && resolved.name ? context.lookupVariable(resolved.name)?.type : resolved;
                    // (a member narrowed out of an applied alias, `Cls<number>` from `Kind<number>`, refers to `Cls` through a reference of its own)
                    for (let i = 0; i < 8 && declared?.kind === 'typeRef' && declared.base && !declared.typeArgs?.length; i++)
                        declared = declared.base;
                    // (the body may be another alias applied to these parameters, `type Emit<X> = Support<'emit', X, X>`, or an intersection
                    // of object types: bound as well, else the members read with the parameter names left open)
                    if (params?.length && (declared?.kind === 'object' || declared?.kind === 'intersection' || declared?.kind === 'typeRef'))
                    {
                        const env = new Map<string, Type<any>>();
                        params.forEach((param, i) => { if (type.typeArgs![i]) bindAliasParam(env, param, type.typeArgs![i]!); });
                        resolved = substituteTypeParams(declared, env);
                    }
                }
                const found = resolved && resolved !== type ? TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly(resolved, member, context, depth + 1, explicitOnly) : undefined;
                // `BinaryExpression<X>` with the class known by name only: its `right: T` is an `X`
                if (found && type.typeArgs?.length && (found.kind === 'typeParam' || found.kind === 'typeRef' && !found.base && !found.typeArgs?.length))
                {
                    let owner: Type<any> | undefined = resolved;
                    for (let i = 0; i < 8 && owner?.kind === 'typeRef'; i++)
                    {
                        const reference: any = owner;
                        // (an imported class is known as a reference into its module)
                        const exported: Type<any> | undefined = reference.modulePath ? context.modules.get(reference.modulePath)?.output?.exports[reference.name] : undefined;
                        owner = reference.base ?? exported ?? (reference.name ? context.lookupVariable(reference.name)?.type : undefined);
                    }
                    const params = owner?.kind === 'class' ? (owner as ClassType<any>).typeParams : undefined;
                    if (params)
                        for (let i = 0; i < params.length; i++)
                            if ((params[i] as { name?: string }).name === (found as { name?: string }).name && type.typeArgs[i])
                                return type.typeArgs[i];
                }
                return found;
            }
            case 'intersection':
            case 'union':
                // a member an intersection part declares wins over the index signature of another part (`{ [phase in K]?: Fn } & { parsingModes: string[] }`)
                for (const part of type.members)
                {
                    const found = TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly(part, member, context, depth + 1, explicitOnly || type.kind === 'intersection');
                    if (found)
                        return found;
                }
                if (type.kind === 'intersection' && !explicitOnly)
                    for (const part of type.members)
                    {
                        const found = TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly(part, member, context, depth + 1);
                        if (found)
                            return found;
                    }
                return undefined;
            default:
                return undefined;
        }
    }

    public static getMember(
        sourceType: Type<any> | undefined,
        member: string | number | Symbol,
        context: TypeInferenceContext<Type<any>>,
        loc: SourceSpan,
        isStaticAccess = false,
        throughSuper = false,
    ): Type<any> | undefined
    {
        if (!sourceType)
            return undefined;
        if (refuseOpaque(context, sourceType, loc))
            return undefined;
        // `Ctx['tokens']`: the declared type of that property
        if (sourceType.kind === 'typeRef' && (sourceType as { indexedAccess?: unknown }).indexedAccess)
        {
            const target = resolveIndexedAccess(context, sourceType);
            if (target)
                return TypeInferenceMemberExpressionWalkerPlugin.getMember(target, member, context, loc, isStaticAccess);
        }
        // every value has `toString(): string` (a generic `T` or an `any` is dispatched on its tag at runtime)
        if (member === 'toString' && (sourceType.kind === 'typeParam'
            || sourceType.kind === 'typeRef' && !sourceType.base && !sourceType.typeArgs?.length && isTypeParamName(sourceType.name)
            || sourceType.kind === 'primitive' && (sourceType.name === 'any' || sourceType.name === 'unknown' || sourceType.name === 'number' || sourceType.name === 'boolean')
            // `symbol`, and a `Symbol` the program only names as a type, have no class imported behind them: held like an `any`
            || sourceType.kind === 'typeRef' && !sourceType.base && (sourceType.name === 'symbol' || sourceType.name === 'Symbol')))
            return { kind: 'function', parameters: [], returnType: stringType };
        let result: Type<any> | undefined;
        switch (sourceType.kind)
        {
            case 'object':
                result = sourceType.properties.get(member)?.type ?? indexedValue(sourceType.indexSignature, member);
                break;

            case 'native':
                if (refuseOpaque(context, sourceType, loc))
                    return undefined as unknown as Type<any>;
                // `p[0]`: a constant index reads the pointee like a computed one
                if (typeof member === 'number' && 'to' in sourceType.native)
                    return pointeeType((sourceType.native as unknown as { to: { kind: string } }).to);
                if (sourceType.native.kind === 'struct')
                {
                    result = sourceType.native.fields.get(member)?.type;
                    if (!result)
                    {
                        context.reportRecoverableError(`cannot access ${String(member)} on native type (native types have a fixed layout)`, loc);
                        return undefined as unknown as Type<any>;
                    }
                }
                break;
            case 'function':
                break;
            case 'primitive':
                switch (sourceType.name)
                {
                    case 'string':
                        return TypeInferenceMemberExpressionWalkerPlugin.getMember(StringClassType, member, context, loc);
                    case 'regex':
                        return TypeInferenceMemberExpressionWalkerPlugin.getMember(RegExpClassType, member, context, loc);
                    case 'number':
                    case 'bigint':
                    case 'boolean':

                        break;
                    case 'undefined':
                    case 'void':
                    case 'null':
                    case 'unknown':
                        // `'kind' in x` narrowing is not modelled: a property of an unknown value is `any`
                        return anyType;
                    case 'never':
                        // a conditional type (`Extract<Union, {..}>`) that could not be evaluated folds to `never`: nothing is known about its members
                        return anyType;
                    case 'any':
                        return anyType;
                }
                break;

            case 'class':
                {
                    if (typeof member === 'number' && indexedElement(sourceType))
                        return indexedElement(sourceType)!;
                    if (typeof member === 'string')
                    {
                        const owner = restrictedOwner(context, sourceType, member, 'private');
                        if (owner && !insideClass(context, owner))
                        {
                            context.reportRecoverableError(`'${member}' is private to ${templateOf(owner.name)}`, loc);
                            return undefined as unknown as Type<any>;
                        }
                        const protectedOwner = restrictedOwner(context, sourceType, member, 'protected');
                        if (protectedOwner && !mayUseProtected(context, protectedOwner, sourceType, isStaticAccess || throughSuper))
                        {
                            context.reportRecoverableError(`'${member}' is protected in ${templateOf(protectedOwner.name)}`, loc);
                            return undefined as unknown as Type<any>;
                        }
                    }
                    let currentType: ClassType<any> | TypeReference<any> | undefined = sourceType;
                    do
                    {
                        if (isStaticAccess)
                        {
                            const staticMember = currentType.staticType.properties.get(member);
                            if (staticMember)
                                return staticMember.type;
                        }

                        // if (currentType.instanceType.kind === 'typeRef')
                        //     throw new Error('Not Implemented')
                        const memberType = currentType.instanceType.properties.get(member);
                        if (memberType)
                            return memberType.type;

                        if (currentType.instanceType.indexSignature)
                            switch (typeof member)
                            {
                                // `o[key]` with a key only known at run time: the index signature of a string-keyed class answers
                                case 'undefined':
                                    if (isAssignableTo(currentType.instanceType.indexSignature.keyType, stringType))
                                        return currentType.instanceType.indexSignature!.valueType;
                                    break;
                                case 'string':
                                    if (isAssignableTo(currentType.instanceType.indexSignature.keyType, StringClassType.instanceType)
                                        || isAssignableTo(currentType.instanceType.indexSignature.keyType, stringType))
                                        return currentType.instanceType.indexSignature!.valueType;
                                    break;
                                case 'number':
                                    if (isAssignableTo(currentType.instanceType.indexSignature.keyType, numberType))
                                        return currentType.instanceType.indexSignature!.valueType;
                                    break;
                                case 'symbol':
                                    throw new Error('Not implemented');
                                // if (isAssignableTo(currentType.instanceType.indexSignature.keyType, StringClassType.instanceType))
                                //     return currentType.instanceType.indexSignature!.valueType;
                            }
                        currentType = currentType.superClass;
                        if (currentType?.kind === 'typeRef')
                        {
                            currentType = resolveGenericOf(context, currentType.base!, currentType.typeArgs) as any;
                        }
                    }
                    while (currentType?.kind === 'class');
                    // a built-in typing surface (`Map`, `Set` written as a type: `_types.ts`) stands for the runtime class of that name:
                    // runtime code reaches the members the surface does not list
                    const runtimeClass = !isStaticAccess && typeof member === 'string' ? lookupRegisteredClass(sourceType.name) : undefined;
                    if (runtimeClass && runtimeClass !== sourceType && runtimeClass.native === true)
                        for (let current: Type<any> | undefined = runtimeClass; current?.kind === 'class'; current = current.superClass as Type<any> | undefined)
                        {
                            const found = current.instanceType.kind === 'object' ? current.instanceType.properties.get(member) : undefined;
                            if (found)
                                return found.type;
                        }
                    // what every class value has, besides the statics it declares
                    if (sourceType.classValue && !sourceType.classValue.native)
                    {
                        if (member === 'name')
                            return stringType;
                        if (member === 'length')
                            return numberType;
                        if (member === 'prototype')
                            return anyType;
                    }
                    // every object inherits `toString()` (Object.prototype)
                    if (member === 'toString')
                        return { kind: 'function', parameters: [], returnType: stringType };
                    // the class that made the object
                    if (member === 'constructor')
                        return constructorType;
                    // a native array (`u32[]`, a `TypedArray<T>`) has a fixed length: what grows is asked for by name
                    if (typedArrayElement(sourceType) && ['push', 'pop', 'shift', 'unshift', 'splice'].includes(String(member)))
                    {
                        const element = formatType(typedArrayElement(sourceType)!);
                        context.reportRecoverableError(`a native array has a fixed length: '${String(member)}' needs a growable array, ECMAScriptArray<${element}>`, loc);
                        return undefined as unknown as Type<any>;
                    }
                    context.reportRecoverableError(`cannot access ${member} on ${sourceType?.name ?? 'unknown'}`, loc);
                    return undefined as unknown as Type<any>;
                }
            case 'union': {
                // non-strict null semantics: `x.y` on `T | undefined` is `T`'s member (what `map.get(k).y` relies on)
                const present = sourceType.members.filter(t => !(t.kind === 'primitive' && (t.name === 'undefined' || t.name === 'null')));
                if (present.length === 1 && present.length < sourceType.members.length)
                    return TypeInferenceMemberExpressionWalkerPlugin.getMember(present[0], member, context, loc, isStaticAccess);
                // absent members (`undefined` / `null`) have no members to read: they would read as `any` and spoil the union (`a?.kind`)
                const memberCandidates = present.length ? present : sourceType.members;
                const membersMember: (Type<any> | undefined)[] = [];
                for (const candidateType of memberCandidates)
                    membersMember.push(TypeInferenceMemberExpressionWalkerPlugin.getMember(candidateType, member, context, loc));
                if (!context.success)
                    return undefined;
                // `(string | Symbol).toString()`: the members spell their result `string` or `String`, and the call gives a `string` either way
                if (member === 'toString' && membersMember.every(isPlainToString))
                    return { kind: 'function', parameters: [], returnType: stringType };
                // members of the same type are that type (`v.value` on `{ kind: 'a'; value: number } | { kind: 'b'; value: number }` is a `number`)
                if (membersMember.every(found => found !== undefined))
                    return unionOf(membersMember as Type<any>[]);
                return { kind: 'union', members: membersMember as Type<any>[] }
            }
            case 'literal':
                // `'abc'.length`, `/a/.test(x)`: members come from the primitive the literal widens to
                return TypeInferenceMemberExpressionWalkerPlugin.getMember(sourceType.parent as Type<any>, member, context, loc, isStaticAccess);
            case 'intersection': {
                // `result[0]` on `string[] & { index: number }`: the element comes from the array part
                if (typeof member === 'number')
                {
                    const arrayPart = sourceType.members.find(part => part.kind === 'typeRef' && part.base?.kind === 'class');
                    if (arrayPart)
                        return TypeInferenceMemberExpressionWalkerPlugin.getMember(arrayPart as Type<any>, member, context, loc, isStaticAccess);
                }
                // the first part that declares it (parts are looked up quietly: most of them will not)
                const found = TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly(sourceType, member, context, 0);
                return found ?? anyType;
            }
            case 'typeParam':
                // `T`: nothing is known about its members
                return anyType;
            case 'tuple':
            {
                // `pair[0]`: the element at that position; `pair.length`
                const tupleElements = (sourceType as { elements: { type: Type<any> }[] }).elements;
                if (typeof member === 'number')
                    return tupleElements[member]?.type ?? anyType;
                if (member === 'length')
                    return numberType;
                return anyType;
            }
            case 'generic':
                // a generic type named without arguments (`PipelineRunResult` for `PipelineRunResult<T = ..>`): its parameters stay unbound
                return TypeInferenceMemberExpressionWalkerPlugin.getMember(sourceType.base as Type<any>, member, context, loc, isStaticAccess);
            case 'enum': {
                const value = sourceType.members.get(String(member));
                if (value !== undefined)
                    return { kind: 'literal', parent: typeof value === 'string' ? stringType : numberType, value };
                break;
            }
            case 'typeParam':
            {
                // a parameter constrained to an object type (renamed with the object suffix): its members are the constraint's
                const bound = lookupObjectConstraint(sourceType.name) as Type<any> | undefined;
                if (bound)
                    return TypeInferenceMemberExpressionWalkerPlugin.getMember(bound, member, context, loc, isStaticAccess);
                return anyType;
            }
            case 'typeRef': {
                const boundByName = !sourceType.base ? lookupObjectConstraint(sourceType.name) as Type<any> | undefined : undefined;
                if (boundByName)
                    return TypeInferenceMemberExpressionWalkerPlugin.getMember(boundByName, member, context, loc, isStaticAccess);
                if (sourceType.base)
                {
                    // `ints[2]` on an `ECMAScriptArray<i32>`
                    const element = typeof member === 'number' ? declaredArrayElement(sourceType) : undefined;
                    if (element)
                        return element;
                    const resolvedType = resolveGenericOf(context, sourceType.base!, sourceType.typeArgs);
                    return TypeInferenceMemberExpressionWalkerPlugin.getMember(resolvedType, member, context, loc, isStaticAccess);
                }

                let classType: Type<any> | undefined = sourceType.name === 'Array' ? ArrayClassType : context.lookupVariable(sourceType.name!)?.type ?? declaredElsewhere(context, sourceType);
                if (classType?.kind !== 'class')
                {
                    if (classType?.kind === 'typeRef')
                    {
                        if (classType.modulePath)
                        {
                            // the exports of a module that is still running (an import cycle) are built from its program
                            let classType2 = exportOfModule(context as never, classType.modulePath!, classType.name!);
                            if (!classType2)
                            {
                                context.reportUnrecoverableError(`${classType.modulePath} does not export ${classType.name}`);
                                return unknownType;
                            }
                            if (classType2)
                            {
                                if (classType.typeArgs?.length)
                                    classType = context.resolveGenericOf!(classType2, classType.typeArgs!);
                                else
                                    classType = classType2;

                            }
                        }
                    }
                    if (classType?.kind === 'typeRef' && classType.base?.kind === 'class')
                        // (`type Table = Map<string, V>`: the arguments of the alias bind the class's parameters)
                        classType = classType.typeArgs?.length && classType.base.typeParams?.length ? context.resolveGenericOf!(classType.base, classType.typeArgs) : classType.base;
                    // an alias bound to an interface / object type (`type A = B<X>`): the reference with a base resolves its members
                    else if (classType?.kind === 'typeRef' && classType.base)
                        return TypeInferenceMemberExpressionWalkerPlugin.getMember(classType, member, context, loc, isStaticAccess);
                    if (classType?.kind === 'intersection' || classType?.kind === 'union')
                        return TypeInferenceMemberExpressionWalkerPlugin.getMember(classType, member, context, loc, isStaticAccess);
                    // `type A = B<X>`: an alias that is itself a reference to another declaration (an interface, a generic class)
                    if (classType?.kind === 'typeRef' && !classType.base && classType.name && classType.name !== sourceType.name)
                        return TypeInferenceMemberExpressionWalkerPlugin.getMember(classType, member, context, loc, isStaticAccess);
                    if (classType?.kind !== 'class' && classType?.kind !== 'enum' && classType?.kind !== 'object')
                    {
                        // a type parameter (`T`) or an alias that was not resolved: its members are not known statically
                        warnUnknownMembers(context, sourceType.name, member, loc);
                        return anyType;
                    }
                }

                // `Array<number>` named without a base: bind the class's type parameters to the reference's arguments
                if (classType?.kind === 'class' && classType.typeParams?.length && sourceType.typeArgs?.length)
                    classType = context.resolveGenericOf!(classType, sourceType.typeArgs);
                // a generic interface applied to its arguments (`MatchingOperator<K, InfixOperator<K>>`): its members with the parameters bound
                else if (classType?.kind === 'object' && sourceType.typeArgs?.length && sourceType.name)
                {
                    const interfaceParams = lookupTypeAliasParams(sourceType.name);
                    if (interfaceParams?.length)
                    {
                        const env = new Map<string, Type<any>>();
                        interfaceParams.forEach((param, i) => { if (sourceType.typeArgs![i]) bindAliasParam(env, param, sourceType.typeArgs![i]!); });
                        classType = substituteTypeParams(classType, env);
                    }
                }

                return TypeInferenceMemberExpressionWalkerPlugin.getMember(classType, member, context, loc, isStaticAccess);
            }
        }

        if (result)
            return result;
        if (sourceType === constructorType && member === 'name')
            return stringType;
        // a function is an object: `f.prototype = x` and other properties live in its property bag (read as `any`)
        // (`f.name` and `f.length` of a function value)
        if (sourceType.kind === 'function')
            return member === 'name' ? stringType : member === 'length' ? numberType : anyType;
        // a value of a string enum is a string (`op[0]`, `op.length`)
        if (sourceType.kind === 'enum' && [...sourceType.members.values()].every(value => typeof value === 'string'))
            return typeof member === 'number'
                ? stringType
                : TypeInferenceMemberExpressionWalkerPlugin.getMember(StringClassType, member, context, loc);
        // `x.constructor` is the function that made the object
        if (member === 'constructor' && sourceType.kind === 'object')
            return constructorType;
        // every object has the members of `Object.prototype`
        if (member === 'toString' && sourceType.kind === 'object')
            return { kind: 'function', parameters: [], returnType: { kind: 'primitive', name: 'string' } } as Type<any>;
        // `'type' in node && node.type === ..`: the `in` check narrows in TypeScript, here an object type without the member is read as `any`
        if (sourceType.kind === 'object')
            return anyType;
        context.reportRecoverableError(`could not determine type of ${String(member)} on ${sourceType.kind}${sourceType.kind === 'primitive' ? ' ' + sourceType.name : ''}`, loc);

        return unknownType;
    }
}

/**
 * says, once per place, that a member is `any` because the type it is read on is not known: the program may name a type that does not exist, or
 * the inference may have missed one. A type parameter and plain JavaScript are `any` on purpose.
 */
function warnUnknownMembers(context: TypeInferenceContext<Type<any>>, name: string | undefined, member: string | number | Symbol, loc: SourceSpan): void
{
    if (!name || isTypeParamName(name) || isBoxedTypeParamName(name) || name.endsWith(OBJECT_SUFFIX) || isAliasParamName(name) || isJavaScriptModule(context))
        return;
    const message = `'${String(member)}' is read as any: the members of the type '${name}' are not known`;
    const offset = loc?.start?.offset;
    // (code is inferred more than once: a read asked for its type again, a function lowered and inferred again)
    for (const reported of context.diagnostics)
        if (reported.message === message && reported.span?.start.offset === offset)
            return;
    context.reportWarning(message, loc);
}

/** `ns.name` where `ns` is a namespace import: the name of the aliased import (`ns.name`), else undefined */
export function namespaceMember(source: ExpressionLite | undefined, member: ExpressionLite, context: TypeInferenceContext<Type<any>>): string | undefined
{
    if (!source || source.type !== ExpressionType.ParameterExpression)
        return undefined;
    const name = (source as { name?: unknown }).name;
    if (typeof name !== 'string' || !(context.lookupVariable(name) as { isNamespace?: boolean } | undefined)?.isNamespace)
        return undefined;
    const property = member.type === ExpressionType.ConstantExpression ? (member as ConstantExpression<unknown>).value : undefined;
    return typeof property === 'string' ? `${name}.${property}` : undefined;
}

/** `getMember` for the walker callback above: the class is not defined yet where that callback is written, so it goes through a function */
/** `throughSuper`: the receiver is `super` (a protected member of a base class is then used without the receiver rule) */
export function memberTypeOf(sourceType: Type<any> | undefined, member: string | number | Symbol, context: TypeInferenceContext<Type<any>>, loc: SourceSpan, isStaticAccess: boolean, throughSuper = false): Type<any> | undefined
{
    return TypeInferenceMemberExpressionWalkerPlugin.getMember(sourceType, member, context, loc, isStaticAccess, throughSuper);
}

/** `context.resolveGeneric(base, ...typeArgs)` as a call without spread */
function resolveGenericOf(context: TypeInferenceContext<Type<any>>, base: Type<any>, typeArgs: Type<any>[] | undefined): Type<any>
{
    return context.resolveGenericOf!(base, typeArgs ?? []) as Type<any>;
}

/** the type a `typeof a.b` (`typeof xs[number]`) written in a type position stands for; undefined for any other type, or when the value is not known */
export function resolveTypeQuery(type: unknown, context: TypeInferenceContext<any>): Type<any> | undefined
{
    const query = type as { typeQuery?: boolean; keyOf?: unknown; name?: string; base?: { name?: string }; typeArgs?: unknown[] } | undefined;
    // `keyof typeof table` of an object with names only: a string
    if (query?.keyOf)
    {
        const owner = resolveTypeQuery(query.keyOf, context);
        // `table = { .. } satisfies Record<string, X>` reads as the record
        const record = owner as { kind?: string; base?: { name?: string }; typeArgs?: { kind?: string; name?: string }[] } | undefined;
        if (record?.kind === 'typeRef' && record.base?.name === 'Record')
        {
            const key = record.typeArgs?.[0];
            return key?.name === 'string' || key?.name === 'String' ? stringType : undefined;
        }
        if (owner?.kind !== 'object')
            return undefined;
        for (const key of owner.properties.keys())
            if (typeof key !== 'string')
                return undefined;
        return stringType;
    }
    // `ReturnType<typeof f>`: what that function gives
    if (query?.base?.name === 'ReturnType' && query.typeArgs?.length === 1)
    {
        const queried = resolveTypeQuery(query.typeArgs[0], context) as { kind?: string; returnType?: Type<any> } | undefined;
        return queried?.kind === 'function' ? queried.returnType : undefined;
    }
    if (!query?.typeQuery || !query.name)
        return undefined;
    let name = query.name;
    let indexes = 0;
    for (; name.endsWith('[]'); indexes++)
        name = name.slice(0, -2);
    let found = TypeInferenceMemberExpressionWalkerPlugin.lookupKeyType(name, context);
    // `typeof A` for a class `A`: the class itself, not an instance of it
    if (!indexes && found?.kind === 'class' && !found.valueType && found.name === name)
        return classValueOf(found);
    for (let index = 0; index < indexes; index++)
    {
        // (an optional property is indexed where it is there)
        const present: Type<any> | undefined = found?.kind === 'union' ? found.members.find(part => part.kind !== 'primitive' || part.name !== 'undefined') : found;
        found = arrayElementOf(present);
    }
    return found;
}
