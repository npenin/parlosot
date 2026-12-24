import { applyAliasArguments } from '../../../semantic/plugins/type-inference/_alias-arguments.js';
import { arrayStructName } from '../../../runtime-classes.js';
import { closurePointer } from '../statements/closure-types.js';
import { classStructName } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { isBoxedTypeParamName, isObjectTypeParamName, isAliasWrittenIn, isTypeParamName, lookupRegisteredAlias } from '../../../semantic/plugins/type-inference/_inheritance.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Statement } from '../../../../parser/statements/index.js';
import type { LocatedASTNode } from '../../../../shared/extensions.js';
import { i32Type, isLLVMType, typeToLLVM, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { PointerClassType, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import { substituteTypeParams } from '../../../semantic/plugins/type-inference/_type-match.js';
import { llvmTypesEqual } from './_type-match.js';
import { jsValueType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';

type InferenceNode = ExpressionLite | Statement;

/**
 * `T | undefined` / `T | null` (optional values) are represented as `T` itself: a null pointer for
 * pointer types. Returns `T`, or undefined if the union is not of that shape.
 */
function nullableMember(type: Type<LLVMIRType>): Type<LLVMIRType> | undefined
{
    if (type.kind !== 'union')
        return undefined;
    const isAbsent = (member: Type<LLVMIRType>): boolean =>
        (member.kind === 'primitive' || member.kind === 'typeRef' && !member.base) && (member.name === 'undefined' || member.name === 'null' || member.name === 'void');
    const present = type.members.filter(member => !isAbsent(member));
    return present.length === 1 && present.length < type.members.length ? present[0] : undefined;
}

function canConvertToLLVM(type: Type<LLVMIRType>, seen = new Set<object>()): boolean
{
    if (seen.has(type))
        return true;
    seen.add(type);

    switch (type.kind)
    {
        case 'native':
            return isLLVMType(type.native);
        case 'literal':
            return type.parent.kind === 'primitive'
                || type.parent.kind === 'native' && isLLVMType(type.parent.native);
        case 'primitive':
        case 'object':
        case 'class':
        case 'enum':
        case 'predicate':
            return true;
        // `string[]` (rest parameters, results): an array class instance
        case 'typeRef':
            return !!type.base && type.base.kind === 'class';
        case 'function':
        {
            for (const parameter of type.parameters)
                if (!canConvertToLLVM(parameter.type, seen))
                    return false;
            return canConvertToLLVM(type.returnType, seen);
        }
        case 'union':
        {
            const member = nullableMember(type);
            return member !== undefined && canConvertToLLVM(member, seen);
        }
        case 'intersection':
            // `A & { x: T }` is one object (all objects share a representation)
        {
            for (const member of (type as { members: Type<LLVMIRType>[] }).members)
                if (member.kind === 'object' || member.kind === 'class' || member.kind === 'typeRef')
                    return true;
            return false;
        }
        default:
            return false;
    }
}

export function getInferredLLVMType(
    context: LLVMTypeInferenceContext,
    expression: InferenceNode
): Type<LLVMIRType> | undefined
{
    const llvmType = context.getType(expression);
    if (llvmType)
        return llvmType;

    const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
    const semanticType = semanticContext?.getType(expression);
    return semanticType ? lowerSemanticType(semanticType, context) : undefined;
}

// A bare `typeRef` coming from another module's signature may name a class this module never imported.
function exportedByName(context: LLVMTypeInferenceContext, name: string): Type<LLVMIRType> | undefined
{
    for (const module of context.modules.values())
    {
        const exported = module.output?.exports[name];
        if (exported?.kind === 'class')
            return exported;
    }
    return undefined;
}

/**
 * What an alias name met out of scope stands for. An interface some module exports is what its name means, but in a module that
 * writes an alias of that name (aliases written inside a function are only known by their name).
 */
export function aliasNamed(context: LLVMTypeInferenceContext, name: string): Type<LLVMIRType> | undefined
{
    const source = (context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName;
    const own = !!source && isAliasWrittenIn(source, name);
    return (own ? undefined : exportedObjectByName(context, name)) ?? lookupRegisteredAlias(name);
}

/** an interface (or object type) some module exports under `name` */
function exportedObjectByName(context: LLVMTypeInferenceContext, name: string): Type<LLVMIRType> | undefined
{
    for (const module of context.modules.values())
    {
        const exported = module.output?.exports[name];
        if (exported?.kind === 'object')
            return exported;
    }
    return undefined;
}

// An alias of plain values (`type Associativity = 'left' | 'right'`) named in a module that never imported it (an `import type` is not bound here).
function exportedAliasByName(context: LLVMTypeInferenceContext, name: string): Type<LLVMIRType> | undefined
{
    for (const module of context.modules.values())
    {
        const exported = module.output?.exports[name];
        // plain-value aliases, unions of any members, and generic aliases (`type Target<T> = string | Pattern<T>`: expanded by the reference's arguments)
        if (exported && (exported.kind === 'literal' || exported.kind === 'union' || exported.kind === 'generic'))
            return exported;
    }
    return undefined;
}

/** The representation of a value whose static type is a type parameter: a pointer-sized slot. */
export const erasedSlotType: LLVMIRType = jsValueType;
const erasedSlot: Type<LLVMIRType> = { kind: 'native', native: erasedSlotType };
/** a value of a plain generic's type parameter is a tagged `Value` box (like `any`) */
const boxedSlot: Type<LLVMIRType> = { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.Value', fields: new Map() } } };

/** a parameter constrained to a plain object type (`T$obj`, see `isObjectTypeParamName`) is a pointer to that object */
const objectSlot: Type<LLVMIRType> = { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.JSObject', fields: new Map() } } };
const slotOfTypeParam = (name: string | undefined): Type<LLVMIRType> => isBoxedTypeParamName(name) ? boxedSlot : isObjectTypeParamName(name) ? objectSlot : erasedSlot;

export function lowerSemanticType(
    type: Type<LLVMIRType> | undefined,
    context?: LLVMTypeInferenceContext
): Type<LLVMIRType> | undefined
{
    if (!type)
        return undefined;

    if (type.kind === 'typeParam')
        return slotOfTypeParam(type.name);

    // `A & { x: T }`: one object, represented like the object member (or the first member that is not a bare reference)
    if (type.kind === 'intersection')
    {
        const representative = type.members.find(member => member.kind === 'typeRef' && member.base?.kind === 'class') ?? type.members.find(member => member.kind === 'object') ?? type.members.find(member => member.kind === 'class') ?? type.members[0];
        return lowerSemanticType(representative, context);
    }

    // `Enum.Member` used as a type: the member's value type (a string or number literal)
    if (type.kind === 'typeRef' && !type.base && type.name?.includes('.') && context)
    {
        const [head, member] = type.name.split('.') as [string, string];
        const found = getActiveSemanticVariableType(context, head) ?? exportedByName(context, head);
        const declared = found ? resolveLLVMTypeReference(context, found) ?? found : undefined;
        if (declared?.kind === 'enum')
        {
            const value = declared.members.get(member);
            return lowerSemanticType(typeof value === 'number' ? { kind: 'primitive', name: 'number' } : { kind: 'primitive', name: 'string' }, context);
        }
    }

    // `RawPointer<T>`: a pointer to `T` as it is stored, whatever width that is
    if (type.kind === 'typeRef' && (type.base === PointerClassType as unknown || !type.base && type.name === 'RawPointer') && type.typeArgs?.length)
    {
        const element = lowerSemanticType(type.typeArgs[0] as Type<LLVMIRType>, context);
        if (element?.kind === 'native')
            return { kind: 'native', native: { kind: 'ptr', to: element.native } };
    }

    // `u8[33]` (an inline property): `[33 x i8]`, nested for `u8[4][3]`
    if (type.kind === 'typeRef' && type.fixedLength !== undefined && type.typeArgs?.length === 1)
    {
        const element = lowerSemanticType(type.typeArgs[0], context);
        return element?.kind === 'native' ? { kind: 'native', native: { kind: 'array', elementType: element.native, count: type.fixedLength } } : undefined;
    }

    let resolvedType: Type<LLVMIRType> = type, typeArgs: Type<LLVMIRType>[] | undefined;
    const seen = new Set<Type<LLVMIRType>>();
    while (resolvedType.kind === 'typeRef' && !seen.has(resolvedType))
    {
        seen.add(resolvedType);
        // (`Alias<X>` may have its name on the base)
        typeArgs = resolvedType.typeArgs?.length ? resolvedType.typeArgs : typeArgs;
        const indexed = (resolvedType as { indexedAccess?: { source: Type<LLVMIRType>; key: string } }).indexedAccess;
        if (indexed && context)
        {
            // `Ctx['tokens']`: the declared type of that property
            const ownerName = (indexed.source as { name?: string }).name;
            const found = ownerName ? getActiveSemanticVariableType(context, ownerName) ?? exportedByName(context, ownerName) : undefined;
            const owner = found ? resolveLLVMTypeReference(context, found) ?? found : undefined;
            const instance = owner?.kind === 'class' ? owner.instanceType : owner;
            const property = instance?.kind === 'object' ? instance.properties.get(indexed.key)?.type : undefined;
            if (!property)
                break;
            resolvedType = property as Type<LLVMIRType>;
        }
        // `Partial<Options<T>>`: a generic alias applied to its arguments is what the alias stands for, with the parameters bound
        else if (resolvedType.base?.kind === 'generic' && resolvedType.base.base && resolvedType.typeArgs?.length && (resolvedType.base.base.kind === 'typeRef' || resolvedType.base.base.kind === 'typeParam'))
        {
            const generic = resolvedType.base as Extract<Type<LLVMIRType>, { kind: 'generic' }>;
            const args = resolvedType.typeArgs as Type<LLVMIRType>[];
            resolvedType = substituteTypeParams(generic.base!, new Map(generic.typeParams.map((param, index) => [(param as { name: string }).name, args[index]!] as const)));
        }
        else if (resolvedType.base)
            resolvedType = resolvedType.base;
        else if (context && resolvedType.modulePath && resolvedType.name
            && context.modules.get(resolvedType.modulePath)?.output?.exports[resolvedType.name])
            resolvedType = context.modules.get(resolvedType.modulePath)!.output!.exports[resolvedType.name]!;
        else if (context && resolvedType.name)
        {
            const referenceName = resolvedType.name as string;
            const found: Type<LLVMIRType> | undefined = getActiveSemanticVariableType(context, referenceName) ?? getActiveSemanticVariableType(context, `#${referenceName}`)
                ?? (isTypeParamName(referenceName) ? undefined : exportedByName(context, referenceName) ?? exportedAliasByName(context, referenceName))
                // an alias declared inside a function (`type Scope = Map<..>;`) is in no module's exports
                ?? aliasNamed(context, referenceName);
            // `ParsedNode<A, B>`, an alias of a union: its members are lowered with the parameters bound
            resolvedType = found?.kind === 'union' ? applyAliasArguments(referenceName, found, typeArgs) : found ?? resolvedType;
        }
        else
            break;
    }

    // `x.k === 'a'` is a boolean that carries narrowing facts: it lowers as the boolean
    if ((type as { kind: string }).kind === 'narrow')
        return lowerSemanticType((type as unknown as { of: Type<LLVMIRType> }).of, context);

    // a generic alias reference (`Record<string, V>`): lowered like what it expands to
    if (resolvedType.kind === 'generic' && resolvedType.base)
        return lowerSemanticType(resolvedType.base, context);

    // an unresolved reference to a type parameter (`T` inside `class Box<T>`): generics are erased to a slot
    if (resolvedType.kind === 'typeParam'
        || resolvedType.kind === 'typeRef' && !resolvedType.base && !resolvedType.modulePath && !resolvedType.typeArgs?.length && isTypeParamName(resolvedType.name))
        return slotOfTypeParam(resolvedType.name);

    // a conditional type left unresolved (`P<T>` with `T` generic): like a type parameter, an erased slot
    if (resolvedType.kind === 'conditional')
    {
        // `Extract<Union, {..}>` / `Exclude<..>`: an object type (a JSObject); other deferred conditionals stay erased slots
        const isObjectBranch = (branch: Type<LLVMIRType>): boolean => branch.kind === 'typeRef' && !isTypeParamName(branch.name) || branch.kind === 'object';
        if (isObjectBranch(resolvedType.trueType as Type<LLVMIRType>) || isObjectBranch(resolvedType.falseType as Type<LLVMIRType>))
            return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.JSObject', fields: new Map() } } };
        return erasedSlot;
    }

    // a type guard (`x is T`) returns a boolean; as a written return type it is still the binary `is` node
    const guard = resolvedType as unknown as { type?: string; operator?: string };
    if (resolvedType.kind === 'predicate' || guard.type === 'binary' && guard.operator === 'is')
        return { kind: 'native', native: { kind: 'i1' } };

    // `any` / `unknown`: a boxed tagged value (value-emit.ts)
    if (resolvedType.kind === 'primitive' && (resolvedType.name === 'any' || resolvedType.name === 'unknown'))
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.Value', fields: new Map() } } };

    // a tuple is an array of pointer-sized slots (each element converted at read / write)
    if (resolvedType.kind === 'tuple')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: arrayStructName(), fields: new Map() } } };

    // an object type (interface, object literal, type alias of one) is a plain object: a JSObject
    if (resolvedType.kind === 'object' && !resolvedType.callSignatures?.length)
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.JSObject', fields: new Map() } } };

    // `Array<U>` named without a base (result of a generic array method): the native array object
    if (resolvedType.kind === 'typeRef' && !resolvedType.base && resolvedType.name === 'Array')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: arrayStructName(), fields: new Map() } } };

    const optionalMember = nullableMember(resolvedType);
    if (optionalMember)
    {
        // a `number` or a `boolean` has no machine value left to say it is absent: the value stays boxed (DYNAMIC_CALL_PLAN.md,
        // step 4). The runtime's own modules are native code.
        const present = optionalMember.kind === 'literal' ? optionalMember.parent : optionalMember;
        const source = (context?.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName;
        // (a type argument, `Map<string, number | undefined>`, may still name them by reference)
        const named = present as { kind: string; name?: string; base?: unknown };
        // (a copy of a runtime class keeps the runtime's representation in any module: `runtimeScalar`, `_monomorphize.ts`)
        if ((named.kind === 'primitive' || named.kind === 'typeRef' && !named.base) && (named.name === 'number' || named.name === 'boolean') && !(source && isRuntimeSource(source))
            && !(named as { runtimeScalar?: boolean }).runtimeScalar)
            return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.Value', fields: new Map() } } };
        return lowerSemanticType(optionalMember, context);
    }

    // `"a"` is a string: a literal type lowers like the primitive it narrows
    if (resolvedType.kind === 'literal' && resolvedType.parent.kind === 'primitive' && resolvedType.parent.name === 'string')
        return lowerSemanticType(resolvedType.parent, context);

    // `c ? "a" : "b"`: a union whose members all lower to the same LLVM type is that type
    if (resolvedType.kind === 'union')
    {
        // `'a' | 'b' | undefined`: an absent member is the null value of the others (a pointer) and does not change the representation
        const isAbsentMember = (member: Type<LLVMIRType>): boolean =>
            member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null' || member.name === 'void');
        const presentMembers = resolvedType.members.filter(member => !isAbsentMember(member));
        const loweredCandidates = presentMembers.length ? presentMembers : resolvedType.members;
        const lowered: (ReturnType<typeof lowerSemanticType>)[] = [];
        for (const candidate of loweredCandidates)
            lowered.push(lowerSemanticType(candidate, context));
        const first = lowered[0];
        let sameRepresentation = first?.kind === 'native';
        for (const member of lowered)
            if (member?.kind !== 'native' || first?.kind !== 'native' || !llvmTypesEqual(member.native, first.native))
                sameRepresentation = false;
        if (first && sameRepresentation)
            return first;
        // members of different representations: a tagged box
        const isNumeric = (member: Type<LLVMIRType> | undefined): boolean => member?.kind === 'native' && ['i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'float', 'double'].includes(member.native.kind);
        if (lowered.length > 1 && lowered.every(member => member?.kind === 'native') && !lowered.every(isNumeric))
            return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.Value', fields: new Map() } } };
        return undefined;
    }

    // `enum Key: u8` / `enum Gesture: cstring`: stored as the native type it names
    if (resolvedType.kind === 'enum' && resolvedType.underlying)
        return resolvedType.underlying === 'cstring'
            ? { kind: 'native', native: { kind: 'cstring' } }
            : lowerSemanticType({ kind: 'typeRef', name: resolvedType.underlying } as Type<LLVMIRType>, context);

    // a value of a string enum is a string
    if (resolvedType.kind === 'enum' && resolvedType.members.size > 0 && [...resolvedType.members.values()].every(value => typeof value === 'string'))
        return lowerSemanticType({ kind: 'primitive', name: 'string' }, context);

    // a value of a numeric enum is a number
    if (resolvedType.kind === 'enum' && resolvedType.members.size > 0 && [...resolvedType.members.values()].every(value => typeof value === 'number'))
        return lowerSemanticType({ kind: 'primitive', name: 'number' }, context);

    // a class itself (`typeof Foo`) is a function value
    if (resolvedType.kind === 'class' && resolvedType.classValue && !resolvedType.classValue.native)
        return { kind: 'native', native: closurePointer };

    // `new () => T` (an anonymous constructor type) is a constructor FUNCTION: a closure object like any other function value
    const anonymousConstructor = resolvedType as unknown as { statementKind?: string; constructors?: unknown[]; properties?: unknown[]; methods?: unknown[] };
    if (anonymousConstructor.statementKind === 'interface-declaration' && anonymousConstructor.constructors?.length
        && !anonymousConstructor.properties?.length && !anonymousConstructor.methods?.length)
        return { kind: 'native', native: closurePointer };

    // a function value (lambda, callback, function-typed parameter) is a closure object
    if (resolvedType.kind === 'function')
        return { kind: 'native', native: closurePointer };

    if (!canConvertToLLVM(resolvedType))
    {
        // a reference nothing declared here resolves (an interface of another module, `RegExp`...) is an object
        if (resolvedType.kind === 'typeRef' && !resolvedType.base && resolvedType.name && !resolvedType.name.includes('.'))
            return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.JSObject', fields: new Map() } } };
        return undefined;
    }

    // The built-in `String` class (what the `string` annotation resolves to) is backed by the ECMAScriptString runtime class.
    if (resolvedType.kind === 'class' && resolvedType.name === 'String')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } } };

    // the built-in `Array` is whichever runtime class the extension configured (runtime-classes.ts)
    if (resolvedType.kind === 'class' && resolvedType.name === 'Array')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: arrayStructName(), fields: new Map() } } };

    // a value type (`struct`) is its struct itself, held by value; any other class is a pointer to its struct
    if (resolvedType.kind === 'class' && resolvedType.valueType)
        return { kind: 'native', native: { kind: 'struct', name: classStructName(resolvedType.name), fields: new Map() } };
    if (resolvedType.kind === 'class')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: classStructName(resolvedType.name), fields: new Map() } } };

    // native types with a fixed member layout (e.g. `native class`) are passed around by pointer to their struct
    if (resolvedType.kind === 'native' && resolvedType.native.kind === 'struct')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: resolvedType.native.name, fields: new Map() } } };

    // At runtime a `string` value is an ECMAScriptString object (see string-emit.ts / ecmascript-base/string.ts).
    if (resolvedType.kind === 'primitive' && resolvedType.name === 'string')
        return { kind: 'native', native: { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } } };

    // an alias resolved to `A & { x: T }`: one object, like its object member
    if (resolvedType.kind === 'intersection')
    {
        const representative = resolvedType.members.find(member => member.kind === 'typeRef' && member.base?.kind === 'class') ?? resolvedType.members.find(member => member.kind === 'object') ?? resolvedType.members.find(member => member.kind === 'class') ?? resolvedType.members[0];
        return lowerSemanticType(representative, context);
    }
    return { kind: 'native', native: typeToLLVM(resolvedType) };
}

export function registerSemanticIndexType(
    context: LLVMTypeInferenceContext,
    type: Type<LLVMIRType> | undefined
): void
{
    if (type?.kind !== 'typeRef' || !type.typeArgs?.[0])
        return;

    let baseType = type.base;
    const seen = new Set<Type<LLVMIRType>>();
    while (baseType?.kind === 'typeRef' && baseType.base && !seen.has(baseType))
    {
        seen.add(baseType);
        baseType = baseType.base;
    }

    if (baseType?.kind !== 'class' || baseType.instanceType.kind !== 'object')
        return;

    const elementType = lowerSemanticType(type.typeArgs[0], context);
    if (!elementType)
        return;

    const names = new Set([type.name, baseType.name].filter((name): name is string => typeof name === 'string'));
    for (const name of names)
    {
        context.currentScope.types.set(name, {
            name,
            type: {
                kind: 'object',
                properties: new Map<PropertyKey, any>(),
                callSignatures: [],
                indexSignature: {
                    keyType: { kind: 'native', native: i32Type },
                    valueType: elementType,
                },
            },
        });
    }
}

export function getSemanticType(
    context: LLVMTypeInferenceContext,
    expression: InferenceNode
): Type<LLVMIRType> | undefined
{
    const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
    return semanticContext?.getType(expression);
}

export function getSemanticVariableType(
    context: LLVMTypeInferenceContext,
    scopeNode: LocatedASTNode,
    name: string
): Type<LLVMIRType> | undefined
{
    const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
    const semanticType = semanticContext?.scopeMap.get(scopeNode)?.variables.get(name)?.type;
    return semanticType ? lowerSemanticType(semanticType, context) : undefined;
}

export function getActiveSemanticVariableType(
    context: LLVMTypeInferenceContext,
    name: string
): Type<LLVMIRType> | undefined
{
    const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
    for (let i = context.scopeStack.length - 1; i >= 0; i--)
    {
        const activeScope = context.scopeStack[i]!;
        const activeScopeOwner = Array.from(context.scopeMap).find(([, scope]) => scope === activeScope)?.[0];
        const type = activeScopeOwner
            ? semanticContext?.scopeMap.get(activeScopeOwner)?.variables.get(name)?.type
            : undefined;
        if (type)
            return type;
    }
    return undefined;
}

/**
 * Follows `typeRef`s to the type they name: an embedded `base`, or the export
 * of the module given by `modulePath` (e.g. an imported class such as `Math`).
 */
export function resolveLLVMTypeReference(
    context: LLVMTypeInferenceContext,
    type: Type<LLVMIRType> | undefined
): Type<LLVMIRType> | undefined
{
    const seen = new Set<Type<LLVMIRType>>();
    while (type?.kind === 'typeRef' && !seen.has(type))
    {
        seen.add(type);
        if (type.base)
            type = type.base;
        else if (type.modulePath && type.name)
            type = context.modules.get(type.modulePath)?.output?.exports[type.name] ?? type;
        else
            break;
    }
    return type;
}

/** the declared type of property `name` of an object type (`undefined` for anything that has no property table) */
export function lookupProperty(container: unknown, name: string | number): Type<LLVMIRType> | undefined
{
    const properties = (container as { properties?: Map<string | number | Symbol, { type: Type<LLVMIRType> }> } | undefined)?.properties;
    if (!properties)
        return undefined;
    const found = properties.get(name);
    return found ? found.type : undefined;
}

