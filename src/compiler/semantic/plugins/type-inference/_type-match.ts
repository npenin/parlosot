import { isConditionalOpen, isOpenConditionalAssignable, isParameterAssignable } from './_open-types.js';
import { registerCompilationState, nestedMapState } from '../../../../pipeline/compilation-state.js';
// ─── typecheck.ts ────────────────────────────────────────────────────────────

import { type ExpressionLite } from "../../../../parser/expressions/index.js";
import
{
    type Type, type PrimitiveType, type PrimitiveKind, type LiteralType, type ObjectType,
    type FunctionType, type ClassType,
    type UnionType,
    type IntersectionType, type TupleType, type EnumType, type TypeReference, type TypeParam, type PropertyDescriptor,
    type ConditionalType,
    type InferType,
    neverType, undefinedType, anyType,
    type NativeType,
    type Operator,
    type PredicateType,
    type GenericDeclarationType
} from "./_types.js";


/** Removes every union member exactly equal to `toExclude` (e.g. drop `undefined`). */
export function excludeFromUnion<Kind>(type: Type<Kind>, toExclude: Type<Kind>): Type<Kind>
{
    const members = type.kind === "union" ? type.members : [type];
    return unionOf(members.filter(m => !typesEqual(m, toExclude)));
}

/** Keeps only union members exactly equal to `toPick` (e.g. isolate `undefined`).
 *  Falls back to `toPick` itself if the union didn't literally contain it —
 *  still a sound narrowing (e.g. narrowing an `unknown`-typed value against
 *  `undefined` should still yield `undefined`, not an empty result). */
export function pickFromUnion<Kind>(type: Type<Kind>, toPick: Type<Kind>): Type<Kind>
{
    const members = type.kind === "union" ? type.members : [type];
    const kept = members.filter(m => typesEqual(m, toPick));
    return kept.length ? unionOf(kept) : toPick;
}

// ════════════════════════════════════════════════════════════════════
//  Cycle guard
//  Recursive types (class Node { next: Node }) would cause infinite
//  recursion without this. We assign each object a stable numeric id
//  via WeakMap and encode pairs as "idA:idB" strings.
// ════════════════════════════════════════════════════════════════════

const _typeIds = new WeakMap<object, number>();
let _nextId = 0;

function tid(t: object): number
{
    let id = _typeIds.get(t);
    if (id === undefined) { id = _nextId++; _typeIds.set(t, id); }
    return id;
}

type Seen = Set<string>;
function pair<T>(a: Type<T>, b: Type<T>): string { return `${tid(a)}:${tid(b)}`; }

function mkSeen(): Seen { return new Set(); }

function nativeTypesEqual(left: unknown, right: unknown, seen = new WeakMap<object, WeakSet<object>>()): boolean
{
    if (left === right)
        return true;
    if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null)
        return false;

    const a = left as { kind?: string;[key: string]: unknown };
    const b = right as { kind?: string;[key: string]: unknown };
    if (a.kind !== b.kind)
        return false;

    const paired = seen.get(left) ?? new WeakSet<object>();
    if (paired.has(right))
        return true;
    paired.add(right);
    seen.set(left, paired);

    switch (a.kind)
    {
        case 'ptr':
            return nativeTypesEqual(a.to, b.to, seen);
        case 'array':
            return a.count === b.count && nativeTypesEqual(a.elementType, b.elementType, seen);
        case 'struct':
        {
            const aFields = a.fields as Map<string, unknown> | undefined, bFields = b.fields as Map<string, unknown> | undefined;
            if (a.name !== b.name || !aFields || !bFields || aFields.size !== bFields.size)
                return false;
            for (const name of Array.from(aFields.keys()))
                if (!bFields.has(name) || !nativeTypesEqual(aFields.get(name), bFields.get(name), seen))
                    return false;
            return true;
        }
        case 'function':
            {
                const aParameters = a.parameters;
                const bParameters = b.parameters;
                if (!Array.isArray(aParameters) || !Array.isArray(bParameters) || aParameters.length !== bParameters.length)
                    return false;
                return nativeTypesEqual(a.returnType, b.returnType, seen)
                    && aParameters.every((parameter, index) =>
                    {
                        const other = bParameters[index] as { type?: unknown } | undefined;
                        return !!other && nativeTypesEqual((parameter as { type?: unknown }).type, other.type, seen);
                    });
            }
        case 'type':
            {
                const aFields = (a as { fields?: unknown[] }).fields;
                const bFields = (b as { fields?: unknown[] }).fields;
                if (!aFields || !bFields || aFields.length !== bFields.length)
                    return false;
                for (let index = 0; index < aFields.length; index++)
                    if (!nativeTypesEqual(aFields[index], bFields[index], seen))
                        return false;
                return true;
            }
        default:
            return true;
    }
}

export enum MatchScore
{
    Incompatible = -1,
    Coercion = 0,   // e.g. int → float implicit widening
    Subtype = 1,   // Dog matches Animal
    Exact = 2,   // string matches string exactly
}

/** Returns a score, or MatchScore.Incompatible if the arg can't satisfy the param. */
export function scoreArgAgainstParam<T>(arg: Type<T> | undefined, param: Type<T>): MatchScore
{
    if (!arg)
        return MatchScore.Incompatible;
    if (typesEqual(arg, param)) return MatchScore.Exact;
    if (isAssignableTo(arg, param)) return MatchScore.Subtype;
    if (isImplicitlyConvertible(arg, param)) return MatchScore.Coercion;
    return MatchScore.Incompatible;
}

type MatchResult<T, TFunc extends FunctionType<T>> = { fn: TFunc; totalScore: number; genericity: number };

function tryMatchCandidate<Kind, TFunc extends FunctionType<Kind>>(fn: TFunc, args: Type<Kind>[]): MatchResult<Kind, TFunc> | null
{
    // an operator may limit the operand types it is a candidate for (`acceptsArguments`)
    const gate = (fn as { acceptsArguments?: (argumentTypes: Type<Kind>[]) => boolean }).acceptsArguments;
    if (gate && !gate(args))
        return null;
    // Optionally infer generic type params first
    const typeEnv: Map<string, Type<Kind>> = fn.typeParams?.length
        ? inferTypeParams(fn, args)   // see Step 5
        : new Map();

    let totalScore = 0;
    let paramIdx = 0;

    for (const element of args)
    {
        const param = fn.parameters[paramIdx];
        if (!param) return null;  // too many args

        // For a rest param, the element type is what each arg must match
        const rawParamType = param.rest
            ? getRestElementType(param.type)   // unwrap T[] → T
            : param.type;

        const resolvedType = typeEnv.size
            ? substituteTypeParams(rawParamType, typeEnv)
            : rawParamType;

        // FIX: scoreArgAgainstParam never returns null — its "no match" value
        // is MatchScore.Incompatible (-1). The old `score === null` check was
        // dead code, so incompatible args never eliminated the candidate; they
        // just dragged totalScore down by 1 and the candidate stayed in the
        // running. That let findOverload accept/rank calls that don't actually
        // type-check, and made OverloadNotFoundError effectively unreachable.
        let score = scoreArgAgainstParam(element, resolvedType);
        if (score === MatchScore.Incompatible) return null;  // this arg fails → candidate eliminated
        // a bare own type parameter (`T`) is bound to whatever the argument is, so it always "matches exactly":
        // that must not beat a concrete overload (`string === string`), so it counts as a subtype match only
        if (fn.typeParams?.length && score === MatchScore.Exact && isBareTypeParam(rawParamType, fn.typeParams))
            score = MatchScore.Subtype;

        totalScore += score;

        if (!param.rest) paramIdx++;  // advance only for non-rest params
    }

    return { fn, totalScore, genericity: fn.typeParams?.length ?? 0 };
}

function isBareTypeParam<Kind>(t: Type<Kind>, typeParams: { name: string }[]): boolean
{
    return (t.kind === 'typeParam' || (t.kind === 'typeRef' && !t.typeArgs?.length)) && typeParams.some(tp => tp.name === t.name);
}

function inferTypeParams<Kind>(fn: FunctionType<Kind>, args: Type<Kind>[]): Map<string, Type<Kind>>
{
    const env = new Map<string, Type<Kind>>();
    const typeParamNames = new Set<string>(fn.typeParams!.map(tp => tp.name));

    for (let i = 0; i < Math.min(args.length, fn.parameters.length); i++)
    {
        collectTypeParamBindings(fn.parameters[i]!.type, args[i]!, typeParamNames, env);
    }

    return env;
}

/** Recursively walk param type and arg type together to bind T → ConcreteType */
function collectTypeParamBindings<Kind>(
    paramType: Type<Kind>,
    argType: Type<Kind>,
    typeParams: Set<string>,
    out: Map<string, Type<Kind>>
): void
{
    // A function's own type params can show up as `{kind:'typeParam', name}`
    // (e.g. ArrayClassType's index signature is written this way) OR as a
    // bare, arg-less `{kind:'typeRef', name}` whose name matches one of the
    // function's declared typeParams (how these operator declarations write
    // TIn/TOut). Both mean "this is one of my own generic params" — check
    // both so neither construction path silently skips inference.
    const isBareOwnTypeParam =
        (paramType.kind === "typeParam" && typeParams.has(paramType.name))
        || (paramType.kind === "typeRef" && !paramType.typeArgs?.length && typeParams.has(paramType.name!));

    if (isBareOwnTypeParam)
    {
        const name = paramType.name!;
        // If already inferred, ensure consistency
        const existing = out.get(name);
        if (!existing)
        {
            out.set(name, argType);
        } else if (!typesEqual(existing, argType))
        {
            // `unknown` / `any` absorb the other side (`x === "a"` with `x: unknown` binds T to `unknown`);
            // a union `unknown | String` would accept neither argument
            const top = [existing, argType].find(t => isPrim(t, 'unknown') || isPrim(t, 'any'));
            // Widen to a union or mark as conflicted — your choice
            out.set(name, top ?? makeUnion(existing, argType));
        }
        return;
    }

    // Recurse into composite types, e.g. Array<T>, Fn<T, U>, etc.
    if (paramType.kind === "generic" && argType.kind === "generic")
    {
        throw new Error('Not supported');
        // if (!typesEqual(paramType.base, argType.base) || paramType.typeParams.length !== argType.typeParams.length) return;
        // for (let i = 0; i < paramType.typeParams.length; i++)
        // {
        //     collectTypeParamBindings(paramType.typeParams[i]!, argType.typeParams[i]!, typeParams, out);
        // }
        // return;
    }

    // typeRef WITH type args, e.g. Array<T> written as a typeRef instead of
    // a GenericType — recurse the same way, matched by name + arity.
    // (a reference may name its class only through its base: `{ base: class Pointer, typeArgs: [i32] }`)
    if (paramType.kind === "typeRef" && argType.kind === "typeRef"
        && paramType.typeArgs?.length && paramType.name === referenceName(argType)
        && paramType.typeArgs.length === (argType.typeArgs?.length ?? 0))
    {
        const paramTypeArgs = (paramType as TypeReference<Kind>).typeArgs!;
        const argReference = argType as TypeReference<Kind>;
        const argTypeArgs = argReference.typeArgs;
        if (!argTypeArgs)
            return;
        for (let i = 0; i < paramTypeArgs.length; i++)
        {
            collectTypeParamBindings(paramTypeArgs[i]!, argTypeArgs[i]!, typeParams, out);
        }
    }
    // ... extend for other generic shapes
}
// ════════════════════════════════════════════════════════════════════
//  Helpers
// ════════════════════════════════════════════════════════════════════

function isPrim<Kind>(t: Type<Kind>, name: PrimitiveKind): boolean
{
    // (written with `if`s: a `&&` / `||` chain over loosely typed operands builds a boxed value at each call)
    if (t.kind === "primitive")
        return t.name === name;
    if (t.kind === 'native')
        return t.native === name;
    return false;
}

/** Unwrap a rest-param type: Array<T> / T[] generic → T, else identity. */
function restElement<Kind>(t: Type<Kind>): Type<Kind>
{
    // if (t.kind === "generic" && t.typeParams.length >= 1)
    //     return t.typeParams[0]!;
    if (t.kind === "tuple")
    {
        const r = t.elements.find(e => e.rest);
        if (r) return r.type;
    }
    return t;
}


// ════════════════════════════════════════════════════════════════════
//  typesEqual
//  Structural equality with one nominal exception: classes and enums
//  are compared by name (not by shape).
// ════════════════════════════════════════════════════════════════════

export function typesEqual<Kind>(a: Type<Kind> | undefined, b: Type<Kind> | undefined, pairs?: Seen): boolean
{
    if (a === b) return true;
    if (a?.kind !== b?.kind) return false;
    // (made only now: most questions are answered above, and this is asked very often)
    const seen: Seen = pairs ?? mkSeen();

    const key = pair(a!, b!);
    if (seen.has(key)) return true; // cycle → assume equal
    seen.add(key);

    switch (a!.kind)
    {

        case "primitive":
            return a.name === (b as PrimitiveType).name;

        case "native":
            return nativeTypesEqual(a.native, (b as NativeType<Kind>).native);

        case "literal": {
            const bl = b as LiteralType<Kind>;
            return a.value === bl.value && typesEqual(a.parent, bl.parent, seen);
        }

        case "typeParam":
            return a.name === (b as TypeParam<Kind>).name;

        case "infer":
            return a.name === (b as InferType).name;

        case 'narrow':
            return typesEqual(a.of, b);
        // return typesEqual({ kind: 'union', members: [a.trueType, a.falseType] }, b);

        case "predicate": {
            const bp = b as PredicateType<Kind>;
            return a.paramName === bp.paramName && typesEqual(a.type, bp.type, seen);
        }

        case "typeRef": {
            const br = b as TypeReference<Kind>;
            return a.name === br.name
                && a.modulePath === br.modulePath
                && a.typeArgs?.length === br.typeArgs?.length
                && (a.typeArgs ?? []).every((t, i) => typesEqual(t, (br.typeArgs ?? [])[i]!, seen));
        }

        case "generic": {
            const bg = b as GenericDeclarationType<Kind>;
            return typesEqual(a.base, bg.base, seen)
                && a.typeParams.length === bg.typeParams.length
                && a.typeParams.every((t, i) => typesEqual(t, bg.typeParams[i]!, seen));
        }

        case "union": {
            if (b!.kind === 'narrow')
                return typesEqual(a, b.of);
            // return typesEqual(a, { kind: 'union', members: [b.trueType, b.falseType] });

            if (b!.kind === 'union')
            {
                // Order-independent: every member of A must have a twin in B
                return a.members.length === b.members.length
                    && a.members.every(m => b.members.some(bm => typesEqual(m, bm, seen)));
            }

            throw new Error('Not implemented union x ' + b!.kind);
        }

        case "intersection": {
            const bi = b as IntersectionType<Kind>;
            return a.members.length === bi.members.length
                && a.members.every(m => bi.members.some(bm => typesEqual(m, bm, seen)));
        }

        case "tuple": {
            const bt = b as TupleType<Kind>;
            return a.elements.length === bt.elements.length
                && a.elements.every((e, i) =>
                {
                    const be = bt.elements[i]!;
                    return e.optional === be.optional
                        && e.rest === be.rest
                        && typesEqual(e.type, be.type, seen);
                });
        }

        case "function":
            return _fnEqual(a, b as FunctionType<Kind>, seen);

        case "object":
            return _objEqual(a, b as ObjectType<Kind>, seen);

        // Nominal ─────────────────────────────────────────────────
        case "class": return a.name === (b as ClassType<Kind>).name;
        case "enum": return a.name === (b as EnumType).name;

        case "conditional": {
            const bc = b as ConditionalType<Kind>;
            return typesEqual(a.checkType, bc.checkType, seen)
                && typesEqual(a.extendsType, bc.extendsType, seen)
                && typesEqual(a.trueType, bc.trueType, seen)
                && typesEqual(a.falseType, bc.falseType, seen);
        }
    }
}

function _fnEqual<Kind>(a: FunctionType<Kind>, b: FunctionType<Kind>, seen: Seen): boolean
{
    return a.parameters.length === b.parameters.length
        && typesEqual(a.returnType, b.returnType, seen)
        && a.parameters.every((p, i) =>
        {
            const bp = b.parameters[i]!;
            return p.optional === bp.optional
                && p.rest === bp.rest
                && typesEqual(p.type, bp.type, seen);
        });
}

function _objEqual<Kind>(a: ObjectType<Kind>, b: ObjectType<Kind>, seen: Seen): boolean
{
    if (a.properties.size !== b.properties.size) return false;
    for (const [name, ap] of a.properties)
    {
        const bp = b.properties.get(name);
        if (!bp) return false;
        if (ap.optional !== bp.optional || ap.readonly !== bp.readonly) return false;
        if (!typesEqual(ap.type, bp.type, seen)) return false;
    }
    if (!!a.indexSignature !== !!b.indexSignature) return false;
    if (a.indexSignature && b.indexSignature)
    {
        if (!typesEqual(a.indexSignature.keyType, b.indexSignature.keyType, seen)) return false;
        if (!typesEqual(a.indexSignature.valueType, b.indexSignature.valueType, seen)) return false;
    }
    return a.callSignatures.length === b.callSignatures.length
        && a.callSignatures.every((s, i) => _fnEqual(s, b.callSignatures[i]!, seen));
}


// ════════════════════════════════════════════════════════════════════
//  isAssignableTo(source, target)
//  Returns true when a value of type `source` can be used where
//  `target` is expected — no coercion needed.
// ════════════════════════════════════════════════════════════════════

/** the class a reference names: its own name, or its base's (`{ base: class Pointer, typeArgs: [i32] }`) */
function referenceName<Kind>(reference: TypeReference<Kind>): string | undefined
{
    if (reference.name !== undefined)
        return reference.name;
    const base = reference.base;
    if (base && base.kind === 'class')
        return base.name;
    return undefined;
}

export function isAssignableTo<Kind>(
    source: Type<Kind>,
    target: Type<Kind>,
    bindings?: Map<string, Type<Kind>>, // resolved type-params
    pairs?: Seen,
): boolean
{
    if (source === target) return true;
    // (made only now: most questions are answered above, and this is asked very often)
    const env: Map<string, Type<Kind>> = bindings ?? new Map();
    const seen: Seen = pairs ?? mkSeen();

    // a bare name (`Point`) on either side stands for what it declares
    const namedSource = resolveNamedReference(source);
    if (namedSource) return isAssignableTo(namedSource, target, env, seen);
    const namedTarget = resolveNamedReference(target);
    if (namedTarget) return isAssignableTo(source, namedTarget, env, seen);

    // A conditional type that reached here hasn't been folded yet — resolve
    // it now (using whatever bindings `env` carries) before anything else.
    if (source.kind === "conditional" || target.kind === "conditional")
    {
        const from = source.kind === "conditional" ? subst(source, env) : source, to = target.kind === "conditional" ? subst(target, env) : target;
        return from.kind === "conditional" || to.kind === "conditional" ? isOpenConditionalAssignable(from, to, (a, b) => isAssignableTo(a, b, env, seen)) : isAssignableTo(from, to, env, seen);
    }

    const key = pair(source, target);
    if (seen.has(key)) return true;
    seen.add(key);

    if (source.kind === 'narrow')
        return isAssignableTo(source.of, target, env, seen);

    if (target.kind === 'narrow')
        return isAssignableTo(source, target.of, env, seen);

    // ── Top/bottom types ───────────────────────────────────────────
    if (isPrim(target, "any") || isPrim(source, "any")) return true;
    if (isPrim(target, "unknown")) return true;
    if (isPrim(source, "unknown"))
        return isPrim(target, "unknown") || isPrim(target, "any");

    if (isPrim(source, "never")) return true;   // never ⊆ everything
    if (isPrim(target, "never")) return false;  // nothing (except never) ⊆ never

    if (isPrim(source, "void"))
        return isPrim(target, "void") || isPrim(target, "unknown") || isPrim(target, "any");

    // ── Type parameter resolution ──────────────────────────────────
    if (source.kind === "typeParam" || target.kind === "typeParam")
        return isParameterAssignable(source, target, env, (from, to) => isAssignableTo(from, to, env, seen));

    // ── Literal → primitive widening ───────────────────────────────
    if (source.kind === "literal")
    {
        if (target.kind === "literal")
            return source.value === target.value
                && typesEqual(source.parent, target.parent);
        // "hello" → string, 42 → number, etc.
        return typesEqual(source.parent, target)
            || isAssignableTo(source.parent, target, env, seen);
    }

    if (target.kind === "literal")
        return typesEqual(source, target.parent)
            || isAssignableTo(source, target.parent, env, seen);

    // ── Union (source): every branch must flow to target ──────────
    if (source.kind === "union")
        return source.members.every(m => isAssignableTo(m, target, env, seen));

    // ── Union (target): source must fit at least one branch ───────
    if (target.kind === "union")
        return target.members.some(m => isAssignableTo(source, m, env, seen));

    // ── Intersection (target): source must satisfy ALL members ────
    if (target.kind === "intersection")
        return target.members.every(m => isAssignableTo(source, m, env, seen));

    // ── Intersection (source): assignable if ANY member fits ──────
    // (The intersection is narrower than any of its members.)
    if (source.kind === "intersection")
        return source.members.some(m => isAssignableTo(m, target, env, seen));

    // ── Primitives ────────────────────────────────────────────────
    if (source.kind === "primitive" && target.kind === "primitive")
        return source.name === target.name;

    // ── Functions ─────────────────────────────────────────────────
    if (source.kind === "function" && target.kind === "function")
        return _fnAssignable(source, target, env, seen);

    // ── Objects (structural) ──────────────────────────────────────
    if (source.kind === "object" && target.kind === "object")
        return _objAssignable(source, target, env, seen);

    // ── Object with call signatures → function target ─────────────
    if (source.kind === "object" && target.kind === "function")
        return source.callSignatures.some(s => _fnAssignable(s, target, env, seen));

    // ── Class → Object (structural check on instance shape) ───────
    if (source.kind === "class" && target.kind === "object")
    {
        const shape = resolveObjectType(source.instanceType, env);
        return shape ? _objAssignable(shape, target, env, seen) : false;
    }

    // two references to the same class with the same arguments, one naming it (`Pointer<i32>`), the other only through its base
    if (source.kind === "typeRef" && target.kind === "typeRef" && source.typeArgs?.length && source.typeArgs.length === target.typeArgs?.length)
    {
        const sourceName = referenceName(source);
        const targetName = referenceName(target);
        if (sourceName !== undefined && sourceName === targetName)
        {
            const targetArgs = target.typeArgs;
            return source.typeArgs.every((argument, i) => typesEqual(argument, targetArgs[i]!));
        }
    }

    // ── The class itself (`typeof A`) is no instance of it ────────
    if (source.kind === "class" && target.kind === "class" && (source.classValue || target.classValue))
        return !!source.classValue && !!target.classValue && isAssignableTo(source.classValue, target.classValue, env, seen);

    // ── Class → Class (nominal + inheritance) ─────────────────────
    if (source.kind === "class" && target.kind === "class")
    {
        if (source.name === target.name) return true;
        if (source.superClass && isAssignableTo(source.superClass, target, env, seen)) return true;
        return source.interfaces.some(i => isAssignableTo(i, target, env, seen));
    }

    // ── Class → Function (constructor type) ───────────────────────
    if (source.kind === "class" && target.kind === "function")
        return source.constructors.some(c => _fnAssignable(c, target, env, seen));

    // ── Tuple ─────────────────────────────────────────────────────
    if (source.kind === "tuple" && target.kind === "tuple")
        return _tupleAssignable(source, target, env, seen);

    if (source.kind === "tuple" && target.kind === "object")
    {
        // e.g. [string, number] → { [n: number]: string|number }
        if (!target.indexSignature) return false;
        return source.elements.every(e =>
            isAssignableTo(e.type, target.indexSignature!.valueType, env, seen));
    }

    // ── Generic (invariant by default) ────────────────────────────
    // Invariance is the safe default; covariance (e.g. Array<Dog> → Array<Animal>)
    // should be opt-in per type, encoded as a variance annotation.
    if (source.kind === "generic" && target.kind === "generic")
        return typesEqual(source.base, target.base)
            && source.typeParams.length === target.typeParams.length
            && source.typeParams.every((a, i) => typesEqual(a, target.typeParams[i]!));

    // ── Enum ──────────────────────────────────────────────────────
    if (source.kind === "enum")
    {
        if (target.kind === "enum") return source.name === target.name;
        if (target.kind === "primitive")
        {
            const vals = [...source.members.values()];
            if (!vals.length) return false;
            return typeof vals[0] === "number"
                ? isPrim(target, "number")
                : isPrim(target, "string");
        }
    }

    return false;
}

// ── Function assignability ──────────────────────────────────────────
// Parameters are CONTRAVARIANT:  (Cat → void) is assignable to (Animal → void)
//   because anything that handles a Cat can certainly handle an Animal.
// Return type is COVARIANT: (…→ Cat) is assignable to (…→ Animal).
// A function with FEWER params is assignable to one with MORE: the extra
//   target params are simply ignored by the source at call time.
//
// FIX: the previous version bounded its loop by src.parameters.length, so once
// every SOURCE param had been walked, any remaining TARGET params were never
// checked at all — even when the source's trailing param is a rest param that
// is supposed to absorb them. That let e.g. `(...args: number[]) => void` be
// reported assignable to `(a: number, b: string) => void`, which is unsound.
// We now loop to max(src.length, tgt.length) and, once source's fixed params
// are exhausted, check any remaining target params against the source's rest
// element type (if it has one).
function _fnAssignable<Kind>(
    src: FunctionType<Kind>,
    tgt: FunctionType<Kind>,
    env: Map<string, Type<Kind>>,
    seen: Seen,
): boolean
{
    if (!isAssignableTo(src.returnType, tgt.returnType, env, seen)) return false;

    const srcLast = src.parameters[src.parameters.length - 1];
    const srcHasRest = !!srcLast?.rest;
    const srcRestType = srcHasRest ? restElement(srcLast!.type) : undefined;

    const maxLen = Math.max(src.parameters.length, tgt.parameters.length);

    for (let i = 0; i < maxLen; i++)
    {
        const sp = src.parameters[i];
        const tp = tgt.parameters[i];

        if (!tp)
        {
            // Source has a required param with no counterpart in target → reject
            if (sp && !sp.optional && !sp.rest) return false;
            continue;
        }

        const tpType = tp.rest ? restElement(tp.type) : tp.type;

        if (!sp)
        {
            // Source ran out of fixed params. Only OK if source's tail is a
            // rest param that can absorb this extra target param.
            if (!srcHasRest)
            {
                if (!tp.optional && !tp.rest) return false;
                continue;
            }
            if (!isAssignableTo(tpType, srcRestType!, env, seen)) return false;
            continue;
        }

        const spType = sp.rest ? restElement(sp.type) : sp.type;

        // Contravariant: target param must be assignable to source param
        if (!isAssignableTo(tpType, spType, env, seen)) return false;
    }
    return true;
}

// ── Object structural assignability ────────────────────────────────
// Every required property of TARGET must exist in SOURCE and be compatible.
// Extra properties in source are silently ignored (open-world assumption).
function _objAssignable<Kind>(
    src: ObjectType<Kind>,
    tgt: ObjectType<Kind>,
    env: Map<string, Type<Kind>>,
    seen: Seen,
): boolean
{
    for (const [name, tp] of tgt.properties)
    {
        const sp = src.properties.get(name);

        if (!sp)
        {
            if (!tp.optional) return false; // missing required property
            continue;
        }

        // readonly mismatch: a readonly source property can't satisfy a mutable
        // target slot because a caller could write a new value through it.
        if (!tp.readonly && sp.readonly) return false;

        if (!isAssignableTo(sp.type, tp.type, env, seen)) return false;
    }

    if (tgt.indexSignature)
    {
        const tgtVal = tgt.indexSignature.valueType;
        if (src.indexSignature)
        {
            if (!isAssignableTo(src.indexSignature.valueType, tgtVal, env, seen)) return false;
        } else
        {
            // Every concrete property in source must fit the target index value type
            for (const [, sp] of src.properties)
                if (!isAssignableTo(sp.type, tgtVal, env, seen)) return false;
        }
    }

    for (const tgtSig of tgt.callSignatures)
    {
        const ok = src.callSignatures.some(s => _fnAssignable(s, tgtSig, env, seen));
        if (!ok) return false;
    }

    return true;
}

/**
 * Resolves a class's instanceType/staticType — now `ObjectType | TypeReference`
 * — down to a concrete ObjectType. A bare ObjectType passes through unchanged.
 * A TypeReference goes through `subst` (the same resolution path everything
 * else uses: the resolveTypeReference hook, or an embedded `.base`), which
 * may land on an ObjectType directly, or on a ClassType — in which case we
 * unwrap to THAT class's instanceType and try again, since referencing
 * another class as your instance shape presumably means "shaped like an
 * instance of that class", not "shaped like the class declaration itself".
 * Returns undefined if it doesn't resolve to a concrete object shape at all.
 */
function resolveObjectType<Kind>(
    t: ObjectType<Kind> | TypeReference<Kind>,
    env: Map<string, Type<Kind>> = new Map(),
): ObjectType<Kind> | undefined
{
    if (t.kind === "object") return t;

    const resolved = subst(t, env);

    if (resolved.kind === "object") return resolved;
    if (resolved.kind === "class") return resolveObjectType(resolved.instanceType, env);

    return undefined;
}

// ── Tuple assignability ─────────────────────────────────────────────
function _tupleAssignable<Kind>(
    src: TupleType<Kind>,
    tgt: TupleType<Kind>,
    env: Map<string, Type<Kind>>,
    seen: Seen,
): boolean
{
    const tgtRequired = tgt.elements.filter(e => !e.optional && !e.rest).length;
    const srcFixed = src.elements.filter(e => !e.rest).length;

    if (srcFixed < tgtRequired) return false; // source can't satisfy all required slots

    for (let i = 0; i < tgt.elements.length; i++)
    {
        const te = tgt.elements[i]!;
        const se = src.elements[i];

        if (!se)
        {
            if (!te.optional && !te.rest) return false;
            continue;
        }

        const seType = se.rest ? restElement(se.type) : se.type;
        const teType = te.rest ? restElement(te.type) : te.type;

        if (!isAssignableTo(seType, teType, env, seen)) return false;
    }
    return true;
}


// ════════════════════════════════════════════════════════════════════
//  isImplicitlyConvertible(source, target)
//  Called ONLY when isAssignableTo already returned false.
//  These are coercions the compiler inserts silently: they change the
//  emitted LLVM IR (a cast instruction), unlike assignability which
//  requires no code transformation.
// ════════════════════════════════════════════════════════════════════

/**
 * Hook for looking up user-defined cast operators available on `source`
 * (e.g. `operator<>(this: string): cstring`). Wire this to wherever your
 * symbol table actually stores them — a class's member list, a global
 * operator table, whatever. Left unset, findCastOperator always misses,
 * so isImplicitlyConvertible behaves exactly as before.
 */
let lookupCastOperators: (<K>(source: Type<K>) => Operator<K, ExpressionLite>[] | undefined) | undefined = undefined;

export function setLookupCastOperators(f: typeof lookupCastOperators)
{
    lookupCastOperators = f;
}

// Whether the `this` of a cast operator takes a simple source type, by a key of that type: the question is asked for every argument
// that does not fit, the answer is almost always no, and working it out allocates.
const castTakes = new WeakMap<object, Map<string, boolean>>();

/** a key that says all there is to say about a simple type, else undefined (a class or an object may still be filled in) */
function simpleTypeKey<Kind>(type: Type<Kind>): string | undefined
{
    if (type.kind === 'primitive')
        return type.name as string;
    if (type.kind === 'native')
    {
        const native = type.native as { kind?: string };
        const kind = native.kind;
        return kind === undefined || kind === 'ptr' || kind === 'struct' || kind === 'array' || kind === 'function' ? undefined : 'native ' + kind;
    }
    return undefined;
}

/**
 * Finds a cast operator on `source` whose declared `this` param accepts
 * `source` and whose returnType is (or flows into) `target`. Returns the
 * operator's FunctionType so callers — codegen included — can see exactly
 * which operator matched, not just a yes/no.
 */
export function findCastOperator<Kind>(
    source: Type<Kind>,
    target: Type<Kind>,
): Operator<Kind, ExpressionLite> | undefined
{
    const candidates = lookupCastOperators?.(source);
    if (!candidates?.length) return undefined;

    // A declared `string` is the `String` class, but string conversions are declared on the primitive.
    const aliases: Type<Kind>[] = source.kind === 'class' && source.name === 'String'
        ? [source, { kind: 'primitive', name: 'string' } as Type<Kind>]
        : [source];

    const key = simpleTypeKey(source);
    const takes = (op: Operator<Kind, ExpressionLite>): boolean =>
    {
        const known = key === undefined ? undefined : castTakes.get(op)?.get(key);
        if (known !== undefined)
            return known;
        const answer = aliases.some(alias => typesEqual(alias, op.parameters[0]!.type) || isAssignableTo(alias, op.parameters[0]!.type));
        if (key !== undefined)
        {
            let answers = castTakes.get(op);
            if (!answers)
                castTakes.set(op, answers = new Map<string, boolean>());
            answers.set(key, answer);
        }
        return answer;
    };

    return candidates.find(op =>
        op.operator === '<>'
        && op.parameters.length === 1
        && takes(op)
        && (typesEqual(op.returnType, target) || isAssignableTo(op.returnType, target))
    );
}

export function isImplicitlyConvertible<Kind>(source: Type<Kind>, target: Type<Kind>): boolean
{
    // a bare name (`MatchScore`) stands for what it declares
    const namedSource = resolveNamedReference(source);
    if (namedSource && namedSource !== source) return isImplicitlyConvertible(namedSource, target);

    // User-defined cast operator: e.g. `operator<>(this: string): cstring`.
    // Treated the same as a built-in coercion — codegen inserts a call to
    // the operator instead of a raw cast instruction.
    if (findCastOperator(source, target)) return true;

    // null / undefined → any object or class slot (non-strict null semantics)
    if (isPrim(source, "null") || isPrim(source, "undefined"))
        return target.kind === "object" || target.kind === "class";

    // Numeric enum → number, string enum → string
    if (source.kind === "enum" && target.kind === "primitive")
    {
        const vals = [...source.members.values()];
        if (!vals.length) return false;
        return typeof vals[0] === "number"
            ? isPrim(target, "number")
            : isPrim(target, "string");
    }

    // number → bigint  (LLVM: sitofp / sext depending on your numerics)
    if (isPrim(source, "number") && isPrim(target, "bigint")) return true;

    // number literal → bigint  (the literal value is safe to widen)
    if (source.kind === "literal"
        && source.parent.kind === 'primitive' && source.parent.name === "number"
        && isPrim(target, "bigint")) return true;

    // Numeric literal → any numeric primitive wider than the literal's natural type
    // e.g. 42 → number is already handled by isAssignableTo (literal → parent).
    // Add further numeric widening here if your language has int32/int64/float32/float64.

    return false;
}

// FIX: this was `throw new Error("Function not implemented.")`. It's reachable
// any time generic inference sees the same type param bound to two different
// concrete arg types (e.g. two args both feeding the same T with different
// types) — so it would crash instead of degrading. Minimal implementation:
// flatten into (or extend) a union, de-duped by typesEqual.
function makeUnion<Kind>(existing: Type<Kind>, argType: Type<Kind>): Type<Kind>
{
    const members = existing.kind === "union" ? existing.members : [existing];
    if (members.some(m => typesEqual(m, argType))) return existing;
    return { kind: "union", members: [...members, argType] } as UnionType<Kind>;
}

export function getRestElementType<Kind>(type: Type<Kind>): Type<Kind>
{
    // Normal case: Array<T>, ReadonlyArray<T>, or any other single-arg generic.
    if (type.kind === "generic")
    {
        if (type.typeParams.length === 1) return type.typeParams[0]!;
        // Multi-arg generics shouldn't appear as rest types, but degrade gracefully.
        if (type.typeParams.length > 1) return { kind: "union", members: type.typeParams };
    }

    // Tuple spread: [...args: [string, number, boolean]]
    // Each slot becomes one branch of a union.
    if (type.kind === "tuple")
    {
        const types = type.elements.map(e => e.type);
        if (types.length === 0) return neverType;
        if (types.length === 1) return types[0]!;
        return { kind: "union", members: types };
    }

    // Unresolved TypeRef (Array<T> that hasn't been instantiated yet).
    if (type.kind === "typeRef" && (type.typeArgs?.length ?? 0) >= 1)
    {
        return type.typeArgs![0]!;
    }

    // any / unknown / primitive rest param — return the type itself.
    return type;
}

// ══════════════════════════════════════════════════════════════════════════════
//  substituteTypeParams
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Walks `type` and replaces every free TypeParamRef whose name is in `env`
 * with the corresponding concrete type.
 *
 * Identity-preserving: if nothing in the subtree changes, the original object
 * reference is returned unchanged (safe to use with referential-equality caches).
 *
 * Shadowing: when recursing into a FunctionType or ClassType that declares its
 * own type parameters, those names are removed from the environment so that inner
 * bindings are not accidentally replaced.
 *
 *   env = { T → string }
 *   substitute(Array<T>)         → Array<string>
 *   substitute((x: T) => T)      → (x: string) => string
 *   substitute(<T>(x: T) => T)   → <T>(x: T) => T   (inner T shadows outer T)
 */
export function substituteTypeParams<Kind>(type: Type<Kind>, env: Map<string, Type<Kind>>): Type<Kind>
{
    if (env.size === 0) return type;   // fast path: nothing to substitute
    return subst(type, env);
}

/**
 * Per-class cache of already-specialized instantiations, keyed by the
 * identity of the type args used. Two jobs:
 *   1. Cycle safety — see specializeClass below.
 *   2. Avoids redoing the same specialization repeatedly (e.g. TypedArray<number>
 *      requested from several call sites).
 * tid() (from the cycle-guard section above) gives a stable id per distinct
 * type OBJECT, so this keys on identity, not structural equality — two
 * separately-constructed-but-equal type args won't share a cache entry, but
 * that only costs a little redundant work, never correctness.
 */
const _classSpecializationCache = new Map<ClassType<any>, Map<string, ClassType<any>>>();

function specializationKey<Kind>(typeArgs: Type<Kind>[]): string
{
    return typeArgs.map(a => tid(a)).join(",");
}

/**
 * Instantiate a generic class DECLARATION with concrete type arguments —
 * e.g. resolving a TypeReference("Box", typeArgs: [string]) against
 * `class Box<T> { value: T }` → the specialized `Box<string>`.
 *
 * This is deliberately NOT the same operation as `subst`'s shadow-avoiding
 * walk: here, the class's own type params in `env` are exactly what we want
 * to bind — that's the whole point of specialization. Nested declarations
 * further down (a method with its own <U>, a nested generic function, etc.)
 * still shadow correctly once we're inside, because they go through the
 * ordinary `subst` recursion, which does remove shadowed names.
 *
 * CYCLE SAFETY: a class whose own members reference its own specialization
 * — e.g. `TypedArray<T>.subarray(): TypedArray<T>` — would otherwise recurse
 * forever: specializing TypedArray<number>'s instanceType requires
 * substituting the subarray method's return type, which requests
 * specializeClass(TypedArrayClassType, [number]) again, which starts the
 * whole process over. We break this the same way you'd tie a recursive data
 * structure together by hand: build a "shell" object, register it in the
 * cache under (classType, typeArgs) BEFORE computing superClass/interfaces/
 * instanceType/staticType, then mutate the shell's fields in place once
 * they're computed. The recursive re-entry finds the shell already in the
 * cache and returns that same reference immediately instead of recursing —
 * by the time anyone actually reads its fields, the outer call has finished
 * populating them.
 */
/** One shared object: specialization keys are by identity. */
const erasedAny: Type<unknown> = { kind: 'primitive', name: 'any' };
let specializationDepth = 0;
const maxSpecializationDepth = 12;

export function specializeClass<Kind>(
    classType: ClassType<Kind>,
    typeArgs: Type<Kind>[],
    env: Map<string, Type<Kind>> = new Map(),
): ClassType<Kind>
{
    const typeParams = (classType.typeParams ?? []) as TypeParam<Kind>[];
    if (typeParams.length === 0) return classType; // non-generic, nothing to bind

    // Polymorphic recursion (`A<T>` holds `B<A<T>>` ...) builds ever larger arguments, so the cache never hits.
    // Like TypeScript's instantiation depth limit: past a nesting depth, arguments are erased to `any`.
    if (specializationDepth > maxSpecializationDepth)
        typeArgs = typeParams.map(() => erasedAny as Type<Kind>);

    const key = specializationKey(typeArgs);
    let cacheForClass = _classSpecializationCache.get(classType);
    if (!cacheForClass) { cacheForClass = new Map(); _classSpecializationCache.set(classType, cacheForClass); }

    const cached = cacheForClass.get(key);
    if (cached) return cached as ClassType<Kind>;

    // const env = new Map<string, Type<Kind>>();
    for (let i = 0; i < typeParams.length; i++)
    {
        // a generic class used without arguments (`Parser`): the missing ones are `any`, as in TypeScript
        const arg = typeArgs[i] ?? typeParams[i]!.default ?? typeParams[i]!.constraint ?? ({ kind: 'primitive', name: 'any' } as Type<Kind>);
        env.set(typeParams[i]!.name, arg);
    }

    // Register the shell BEFORE recursing — this is what breaks the cycle.
    // typeParams: [] marks it as no-longer-generic, same as specializeFunction
    // does — without this, the result is fully substituted but still reports
    // itself as generic to anything checking typeParams.length.
    const shell: ClassType<Kind> = { ...classType, typeParams: [], appliedTypeArgs: typeParams.map(param => env.get(param.name)!), genericOrigin: classType };
    cacheForClass.set(key, shell);

    specializationDepth++;
    try
    {
        shell.superClass = classType.superClass
            ? subst(classType.superClass, env) as ClassType<Kind> | TypeReference<Kind>
            : undefined;
        shell.interfaces = substAll(classType.interfaces, env);
        shell.instanceType = subst(classType.instanceType, env) as ObjectType<Kind>;
        shell.staticType = subst(classType.staticType, env) as ObjectType<Kind>;
        shell.constructors = substAll(classType.constructors, env) as FunctionType<Kind>[];
    }
    catch (e)
    {
        // Don't leave a half-populated shell permanently cached — a future
        // attempt (after fixing whatever threw) should get a fresh try, not
        // this broken one forever.
        cacheForClass.delete(key);
        throw e;
    }
    finally
    {
        specializationDepth--;
    }

    return shell;
}

/** Drops the cached instantiations of `classType` (its members changed after some were made). */
export function forgetSpecializations(classType: ClassType<any>): void
{
    _classSpecializationCache.delete(classType);
}

const _functionSpecializationCache = new Map<FunctionType<any>, Map<string, FunctionType<any>>>();

/**
 * Clears both specialization caches. Neither cache invalidates itself when
 * the substitution logic changes — a shell computed by an older (buggier)
 * version of subst/specializeClass/specializeFunction earlier in the same
 * process will keep being returned as-is forever, since from the cache's
 * point of view it's just "already computed". If you're iterating on this
 * file in a long-lived process (REPL, watch mode, a debugger session kept
 * open across edits) rather than restarting between runs, call this between
 * test attempts so stale pre-fix results don't mask whether a new fix
 * actually works.
 */
export function clearSpecializationCaches(): void
{
    _classSpecializationCache.clear();
    _functionSpecializationCache.clear();
}

/**
 * Instantiate a generic function DECLARATION with concrete type arguments —
 * e.g. `foo<string>` against `function foo<T>(x: T): T[]` → `(x: string) => string[]`.
 *
 * Mirrors specializeClass, but for the opposite reason: subst's "function"
 * case calls removeShadows on the function's OWN typeParams before recursing,
 * because that's correct when subst reaches a nested generic function
 * incidentally while walking an unrelated outer substitution (real shadowing).
 * That means calling `subst(fnType, env)` directly here would strip out
 * exactly the bindings you're trying to apply, before they take effect, and
 * hand you back the original unspecialized function.
 *
 * So specializeFunction substitutes into params/returnType itself, bypassing
 * the function case's shadow-removal at this one entry point. Any further
 * nested generic function found while walking params/returnType still goes
 * through ordinary `subst`, so real shadowing further down is unaffected.
 *
 * Same cache-then-mutate cycle guard as specializeClass, for the same reason:
 * a generic method whose own return type re-references its enclosing generic
 * type (or itself) would otherwise recurse forever.
 */
export function specializeFunction<Kind>(
    fnType: FunctionType<Kind>,
    typeArgs: Type<Kind>[],
    env: Map<string, Type<Kind>> = new Map(),
): FunctionType<Kind>
{
    const typeParams = (fnType.typeParams ?? []) as TypeParam<Kind>[];
    if (typeParams.length === 0) return fnType; // non-generic, nothing to bind

    const key = specializationKey(typeArgs);
    let cacheForFn = _functionSpecializationCache.get(fnType);
    if (!cacheForFn) { cacheForFn = new Map(); _functionSpecializationCache.set(fnType, cacheForFn); }

    const cached = cacheForFn.get(key);
    if (cached) return cached as FunctionType<Kind>;

    // const env = new Map<string, Type<Kind>>();
    for (let i = 0; i < typeParams.length; i++)
    {
        const arg = typeArgs[i] ?? typeParams[i]!.constraint ?? ({ kind: 'primitive', name: 'any' } as Type<Kind>);
        env.set(typeParams[i]!.name, arg);
    }

    const shell: FunctionType<Kind> = { ...fnType, typeParams: [] };
    cacheForFn.set(key, shell);

    try
    {
        shell.parameters = fnType.parameters.map(p =>
        {
            const t = subst(p.type, env);
            return t === p.type ? p : { ...p, type: t };
        });
        shell.returnType = subst(fnType.returnType, env);
    }
    catch (e)
    {
        cacheForFn.delete(key);
        throw e;
    }

    return shell;
}

export function specializeTypeRef<Kind>(
    typeRef: TypeReference<Kind>,
    typeArgs: (Type<Kind> | undefined)[],
    env: Map<string, Type<Kind>> = new Map()
): Type<Kind>
{
    const typeParams = typeRef.typeArgs ?? [];
    if (typeParams.length === 0) return typeRef; // non-generic, nothing to bind

    if (typeRef.base?.kind === 'class')
        if (typeRef.base.typeParams?.length)
            return specializeClass(typeRef.base, typeArgs as Type<Kind>[]);
        else
            throw new Error(`The class ${typeRef.base.name} is not generic`);


    if (typeRef.base?.kind === 'function')
        if (!typeRef.base.typeParams?.length)
            return specializeFunction(typeRef.base, typeArgs as Type<Kind>[]);
        else
            throw new Error(`The function ${JSON.stringify(typeRef.base)} is not generic`);


    return typeRef;
}

export function specializeGeneric<Kind>(
    typeRef: GenericDeclarationType<Kind>,
    typeArgs: (Type<Kind> | undefined)[],
    env: Map<string, Type<Kind>> = new Map()
): Type<Kind>
{
    const typeParams = typeRef.typeParams ?? [];
    if (typeParams.length === 0) return typeRef; // non-generic, nothing to bind

    typeParams.forEach((t, i) =>
    {
        const result = typeArgs[i] ?? t.default;
        if (!result)
            throw new Error(`No type provided for ${typeParams[i]?.name}`);
        env.set(t.name, result);
    })

    if (!typeRef.base)
        throw new Error('No base type to specialize');

    return subst(typeRef.base, env);

    // return typeRef;
}

/**
 * General conditional-type constructor:
 * `checkType extends extendsType ? trueType : falseType`.
 *
 * Whether this distributes over a union is decided entirely by the SHAPE of
 * checkType, not by anything you pass here — see the "conditional" case in
 * subst. Pass checkType as a bare `{ kind: 'typeParam', name }` for TS's
 * usual distributive behavior, or wrap it (e.g. with nonDistributive below)
 * to opt out.
 */
export function conditionalOf<K>(
    checkType: Type<K>,
    extendsType: Type<K>,
    trueType: Type<K>,
    falseType: Type<K>,
): ConditionalType<K>
{
    return { kind: "conditional", checkType, extendsType, trueType, falseType };
}

/**
 * Wraps a type in a single-element tuple: `T` → `[T]`.
 *
 * Apply this to BOTH checkType and extendsType to force non-distributive
 * evaluation, matching TS's `[T] extends [U] ? X : Y` idiom. Once checkType
 * isn't a bare TypeParamRef, subst's "conditional" case skips distribution
 * and instead does a single isAssignableTo test comparing the whole bound
 * type (union or not) against extendsType — e.g. `Excludes<T, U> =
 * [T] extends [U] ? never : T` won't strip members out of a union the way
 * `Mandatory` does; it tests the union as a whole.
 */
export function nonDistributive<K>(type: Type<K>): TupleType<K>
{
    return { kind: "tuple", elements: [{ type, optional: false, rest: false }] };
}

/**
 * `type Mandatory<T> = T extends undefined ? never : T`
 *
 * A conditional type over the given (bare) type param name. checkType being
 * a bare TypeParamRef is what makes it distribute over a union once bound —
 * see the "conditional" case in subst.
 */
export function mandatoryOf<K>(typeParamName: string): ConditionalType<K>
{
    return conditionalOf<K>(
        { kind: "typeParam", name: typeParamName },
        undefinedType,
        neverType,
        { kind: "typeParam", name: typeParamName },
    );
}

/** `infer name` — a capture site inside a conditional's extendsType. */
export function inferOf(name: string): InferType
{
    return { kind: "infer", name };
}

/**
 * `type ReturnType<T> = T extends (...args: any) => infer R ? R : never`
 *
 * checkType is left as a parameter (rather than always a bare typeParam
 * name, unlike mandatoryOf) specifically so this composes with a mutable
 * "shell" FunctionType you're still populating — e.g. registering a
 * method's own return type as `returnTypeOf(methodShell)` and mutating
 * methodShell.returnType to point at the result in place, the same
 * tie-the-knot pattern specializeClass/specializeFunction already use for
 * cyclic references. That's what actually breaks the "return type depends
 * on the method's own body" chicken-and-egg problem: the conditional refers
 * to the shell, and gets forced once the shell's real signature is known.
 */
export function returnTypeOf<K>(checkType: Type<K>): ConditionalType<K>
{
    return conditionalOf<K>(
        checkType,
        {
            kind: "function",
            parameters: [{ name: "args", type: anyType, optional: false, rest: true }],
            returnType: inferOf("R"),
        },
        { kind: "typeParam", name: "R" },
        neverType,
    );
}

/**
 * `type Parameters<T> = T extends (...args: infer P) => any ? P : never`
 *
 * The infer sits IN the rest slot itself, not the return type — inferMatch's
 * function case special-cases exactly this, binding P to a tuple built from
 * every one of checkType's params rather than a single type.
 */
export function parametersOf<K>(checkType: Type<K>): ConditionalType<K>
{
    return conditionalOf<K>(
        checkType,
        {
            kind: "function",
            parameters: [{ name: "args", type: inferOf("P"), optional: false, rest: true }],
            returnType: anyType,
        },
        { kind: "typeParam", name: "P" },
        neverType,
    );
}

/**
 * Hook for resolving a TypeReference to its declaration (class, function
 * alias, etc). Wire this up to your existing module/symbol resolution. Left
 * unset, typeRef substitution falls back to rebuilding the reference with
 * substituted type args (no specialization) — same behavior as before.
 */
export let typeReferenceHook: (<K>(ref: TypeReference<K>) => Type<K> | undefined) | undefined = undefined;

/** Resolves a bare named reference (`Point`) to the interface / class / alias it names (set while inferring). */
let namedTypeResolver: (<K>(ref: TypeReference<K>) => Type<K> | undefined) | undefined;
export function setNamedTypeResolver(resolver: typeof namedTypeResolver): void { namedTypeResolver = resolver; }
function resolveNamedReference<K>(type: Type<K>): Type<K> | undefined
{
    // (a declaration whose type is not known yet, an unannotated parameter, has none)
    if (!type || type.kind !== 'typeRef' || type.base || type.typeArgs?.length || type.modulePath || !namedTypeResolver)
        return undefined;
    const resolved = namedTypeResolver(type);
    return resolved && resolved !== type && resolved.kind !== 'typeRef' ? resolved : undefined;
}

// ─── Internal recursive worker ─────────────────────────────────────────────

function subst<Kind>(type: Type<Kind>, env: Map<string, Type<Kind>>): Type<Kind>
{
    // a declaration whose type is not known yet (an unannotated parameter): nothing to substitute
    if (!type)
        return type;
    switch (type.kind)
    {

        // ── Direct replacement ──────────────────────────────────────────────
        case "typeParam": {
            return env.get(type.name) ?? type;
        }

        case "predicate": {
            const newInner = subst(type.type, env);
            if (newInner === type.type) return type;
            return { ...type, type: newInner };
        }

        // ── Leaf types — no type params to substitute ───────────────────────
        case "primitive":
        case "literal":
        case "enum":
            return type;

        // ── Generic<T1, T2, …> — recurse into base and every arg ────────────
        case "generic": {
            const g = type as GenericDeclarationType<Kind>;
            const newBase = g.base && subst(g.base, env);
            const newArgs = substAll(g.typeParams, env) as TypeParam<Kind>[];
            if (newBase === g.base && newArgs === g.typeParams) return type;
            return { ...g, base: newBase, typeParams: newArgs };
        }

        // ── Function — remove shadowed params before recursing ───────────────
        case "function": {
            const f = type as FunctionType<Kind>;
            const inner = removeShadows(env, f.typeParams ?? []);

            const newParams = f.parameters.map(p =>
            {
                const t = subst(p.type, inner);
                return t === p.type ? p : { ...p, type: t };
            });
            const newReturn = subst(f.returnType, inner);

            if (newParams.every((p, i) => p === f.parameters[i]) && newReturn === f.returnType)
                return type;
            return { ...f, parameters: newParams, returnType: newReturn };
        }

        // ── Object — recurse into properties, call signatures, index sig ─────
        case "object": {
            const o = type as ObjectType<Kind>;
            let propsChanged = false;
            const newProps = new Map<string | number | Symbol, PropertyDescriptor<Kind>>();

            for (const [k, p] of o.properties)
            {
                const t = subst(p.type, env);
                if (t !== p.type)
                {
                    newProps.set(k, { ...p, type: t });
                    propsChanged = true;
                } else
                {
                    newProps.set(k, p);
                }
            }

            const newSigs = o.callSignatures.map(s => subst(s, env) as FunctionType<Kind>);
            const sigsChanged = newSigs.some((s, i) => s !== o.callSignatures[i]);

            let newIdx = o.indexSignature;
            if (o.indexSignature)
            {
                const k = subst(o.indexSignature.keyType, env);
                const v = subst(o.indexSignature.valueType, env);
                if (k !== o.indexSignature.keyType || v !== o.indexSignature.valueType)
                {
                    // (the rest kept: `keyPrefix`, the names a mapped type `[key in `can_${P}`]` covers)
                    newIdx = { ...o.indexSignature, keyType: k, valueType: v };
                    propsChanged = true;
                }
            }

            if (!propsChanged && !sigsChanged) return type;
            return { ...o, properties: newProps, callSignatures: newSigs, indexSignature: newIdx };
        }

        // ── Class — a class reached directly here (not via a typeRef) with
        // typeParams already empty is either non-generic or already fully
        // specialized (specializeClass always clears typeParams on its
        // output) — nothing to do, pass it through unchanged.
        //
        // A class reached here that's STILL generic is, in every case we've
        // seen in this codebase, a raw self-reference — e.g. ArrayClassType's
        // own constructor has `returnType: ArrayClassType` with no typeRef
        // wrapper at all. Route it through specializeClass so it gets the
        // same cycle-safe cache used for typeRef-mediated self-references
        // (TypedArray<T>.subarray()): reconstruct this class's own typeArgs
        // from env and delegate, rather than substituting fields inline here
        // unprotected. This assumes env is keyed by THIS class's own type
        // param names — true for genuine self-reference, since env
        // originates from specializing this exact class. It would bind
        // wrong if an unrelated still-generic class were embedded raw here
        // with type param names that happen to collide with env's current
        // keys — but every cross-class reference in this codebase goes
        // through typeRef+base instead, so that shouldn't arise. Flagging
        // the assumption in case some other embedding pattern shows up.
        case "class": {
            const c = type as ClassType<Kind>;
            // (typed: natively an unannotated list is `any`, and its `map` / `some` read bad elements)
            const typeParams = (c.typeParams ?? []) as TypeParam<Kind>[];

            // a specialization made while an argument was still free (`Array<U>` inside `mapTo<U>`): bind it now
            if (c.genericOrigin && c.appliedTypeArgs)
            {
                const boundArgs = substAll(c.appliedTypeArgs, env);
                return boundArgs === c.appliedTypeArgs ? type : specializeClass(c.genericOrigin, boundArgs);
            }

            if (typeParams.length === 0) return type;

            const typeArgs: (Type<Kind> | undefined)[] = typeParams.map(tp => env.get(tp.name));
            if (typeArgs.some(a => a === undefined)) return type; // can't fully resolve yet — leave as-is (deferred)

            return specializeClass(c, typeArgs as Type<Kind>[]);
        }

        // ── Union / intersection — recurse into every member ─────────────────
        case "union": {
            const newMembers = substAll((type as UnionType<Kind>).members, env);
            if (newMembers === (type as UnionType<Kind>).members) return type;
            return { ...type, members: newMembers };
        }

        case "intersection": {
            const newMembers = substAll((type as IntersectionType<Kind>).members, env);
            if (newMembers === (type as IntersectionType<Kind>).members) return type;
            return { ...type, members: newMembers };
        }

        // ── Tuple — recurse into every element ───────────────────────────────
        case "tuple": {
            const t = type as TupleType<Kind>;
            const newElems = t.elements.map(e =>
            {
                const et = subst(e.type, env);
                return et === e.type ? e : { ...e, type: et };
            });
            if (newElems.every((e, i) => e === t.elements[i])) return type;
            return { ...t, elements: newElems };
        }

        // ── TypeRef — substitute into type arguments, and specialize the
        // resolved declaration when it's a generic class ─────────────────────
        case "typeRef": {
            if (type.typeArgs?.length)
            {
                const newArgs = substAll(type.typeArgs, env);

                // Prefer an already-embedded `.base` on the reference itself —
                // several of your declarations (TypedArrayClassType's
                // superClass, subarray's returnType, ...) carry the resolved
                // declaration directly rather than needing a symbol-table
                // lookup. Only fall back to resolveTypeReference for refs
                // that don't have one. (Previously this only consulted
                // resolveTypeReference, and "worked" for base-only refs
                // purely by accident: with the hook unset, `resolved` fell
                // back to `type` itself, which happened to satisfy the
                // typeRef branch below and route into specializeTypeRef —
                // which is what actually reads `.base`. The moment the hook
                // is wired and returns undefined for a name-less ref, that
                // accidental path stops firing and `.base` never gets
                // specialized at all.)
                const resolved = type.base ?? typeReferenceHook?.(type);

                if (resolved?.kind === "class")
                {
                    const key = specializationKey(newArgs);
                    let cacheForClass = _classSpecializationCache.get(resolved);
                    if (!cacheForClass) { cacheForClass = new Map(); _classSpecializationCache.set(resolved, cacheForClass); }

                    const cached = cacheForClass.get(key);
                    if (cached) return cached as ClassType<Kind>;

                    return specializeClass(resolved, newArgs, env);
                }
                if (resolved?.kind === "function")
                    return specializeFunction(resolved, newArgs, env);
                if (resolved?.kind === "typeRef" && resolved.typeArgs?.length)
                    return specializeTypeRef(resolved, newArgs, env);
                if (resolved?.kind === 'generic')
                    return specializeGeneric(resolved, newArgs, env);

                if (newArgs === type.typeArgs) return type;
                return { ...type, typeArgs: newArgs };
            }
            const newType = type.name ? env.get(type.name) : type;
            return newType ?? type;
        }

        // ── Conditional (T extends U ? X : Y) ─────────────────────────────
        // Distributes over a union exactly when TS would: checkType, as
        // WRITTEN, is a bare type param (not wrapped in a tuple or anything
        // else) and it's bound to a union. That's what turns
        // `Mandatory<string | undefined>` into `string` instead of `never` —
        // each member is tested separately and the survivors are re-unioned.
        // Otherwise it resolves once checkType/extendsType are fully concrete,
        // or is returned unresolved (still carrying whatever got substituted
        // into it) if a free type param remains — i.e. deferred, same as TS.
        case "conditional": {
            const c = type as ConditionalType<Kind>;

            const distributionParamName =
                c.checkType.kind === "typeParam" ? c.checkType.name
                    : (c.checkType.kind === "typeRef" && !c.checkType.typeArgs?.length) ? c.checkType.name
                        : undefined;

            if (distributionParamName !== undefined)
            {
                const bound = env.get(distributionParamName);
                if (bound?.kind === "union")
                {
                    // a nested union (`type A = | B | C` inside another union) distributes member by member too
                    const flatten = (union: UnionType<Kind>): Type<Kind>[] => union.members.flatMap(member => member.kind === 'union' ? flatten(member as UnionType<Kind>) : [member]);
                    const branches = flatten(bound).map(member =>
                    {
                        const memberEnv = new Map(env);
                        memberEnv.set(distributionParamName, member);
                        return evalConditionalBranch(c, memberEnv);
                    });
                    const union = unionOf(branches);
                    // every member was decided (`Exclude<number | string, null | undefined>` is its own argument): nothing is left to defer
                    if (!typesEqual(union, bound) || branches.every(branch => branch.kind !== 'conditional'))
                        return union;

                    const checkType = subst(c.checkType, env);
                    const extendsType = subst(c.extendsType, env);


                    const trueEnv = new Map(env);
                    trueEnv.set(distributionParamName, pickFromUnion(checkType, extendsType));

                    const falseEnv = new Map(env);
                    falseEnv.set(distributionParamName, excludeFromUnion(checkType, extendsType));

                    return {
                        kind: 'conditional',
                        checkType,
                        extendsType,
                        falseType: subst(c.falseType, trueEnv),
                        trueType: subst(c.trueType, falseEnv),
                    }
                }
            }

            return evalConditionalBranch(c, env);
        }

        default:
            return type;
    }
}

/** Substitutes into one branch of a conditional and folds it if both sides
 *  of `extends` are now concrete; returns a deferred (still-conditional)
 *  node otherwise. */
function evalConditionalBranch<Kind>(c: ConditionalType<Kind>, env: Map<string, Type<Kind>>): Type<Kind>
{
    const checkType = subst(c.checkType, env);
    const extendsType = subst(c.extendsType, env);

    if (isConditionalOpen(checkType, extendsType, containsTypeParam, (source, bindings) => isAssignableTo(source, extendsType, bindings)))
    {
        return {
            ...c,
            checkType,
            extendsType,
            trueType: subst(c.trueType, env),
            falseType: subst(c.falseType, env),
        };
    }

    if (containsInfer(extendsType))
    {
        const bindings = new Map<string, Type<Kind>>();
        const matched = inferMatch(checkType, extendsType, bindings);
        if (!matched) return subst(c.falseType, env);

        // Merge captured infer bindings into env — trueType's `infer R`
        // REFERENCES are ordinary typeParam refs (see InferType's doc
        // comment), so this is all subst needs to resolve them.
        const mergedEnv = new Map(env);
        for (const [name, bound] of bindings) mergedEnv.set(name, bound);
        return subst(c.trueType, mergedEnv);
    }

    return isAssignableTo(checkType, extendsType)
        ? subst(c.trueType, env)
        : subst(c.falseType, env);
}

/** True if `type` contains an `infer` binder anywhere inside it. */
function containsInfer<Kind>(type: Type<Kind>, seen: Set<object> = new Set()): boolean
{
    if (seen.has(type)) return false;
    seen.add(type);

    switch (type.kind)
    {
        case "infer": return true;
        case "predicate":
            return containsInfer(type.type, seen);
        case "primitive":
        case "native":
        case "literal":
        case "enum":
        case "typeParam":
            return false;
        case "generic":
            return type.base && containsInfer(type.base, seen) || type.typeParams.some(a => containsInfer(a, seen));
        case "function":
            return type.parameters.some(p => containsInfer(p.type, seen)) || containsInfer(type.returnType, seen);
        case "object":
            return [...type.properties.values()].some(p => containsInfer(p.type, seen))
                || type.callSignatures.some(s => containsInfer(s, seen))
                || (!!type.indexSignature && (containsInfer(type.indexSignature.keyType, seen) || containsInfer(type.indexSignature.valueType, seen)));
        case "class":
            return containsInfer(type.instanceType, seen) || containsInfer(type.staticType, seen)
                || type.constructors.some(c => containsInfer(c, seen));
        case "union":
        case "intersection":
            return type.members.some(m => containsInfer(m, seen));
        case "tuple":
            return type.elements.some(e => containsInfer(e.type, seen));
        case "typeRef":
            return !!type.typeArgs?.some(a => containsInfer(a, seen));
        case "conditional":
            return containsInfer(type.checkType, seen) || containsInfer(type.extendsType, seen)
                || containsInfer(type.trueType, seen) || containsInfer(type.falseType, seen);
        default:
            return false;
    }
}

/**
 * Structurally matches `checkType` against `pattern` (an extendsType that
 * may contain `infer` binders), capturing what each `infer name` lines up
 * with into `bindings`. Returns whether the shapes matched at all — an
 * `infer` slot always "matches" (that's the point), but the surrounding
 * structure still has to correspond (same function arity/generic base/tuple
 * length/etc.) for the match to succeed overall.
 *
 * SCOPE — this covers what ReturnType<T>/Parameters<T>/Awaited<T>-style
 * utilities actually need: function (params + returnType, with rest-param
 * handling — including `infer` occupying the rest slot itself, which binds
 * to a TUPLE of the remaining checkType params, not a single type), generic,
 * tuple, typeRef, and the leaf kinds. object/union/intersection patterns
 * fall back to typesEqual (no descent, no capture) — real TS infer can
 * reach into those too (e.g. `T extends { a: infer A } ? A : never`); that's
 * a real gap, not an oversight, flagged rather than silently unsupported.
 *
 * SIMPLIFICATION vs. real TS — multiple occurrences of the same infer name
 * always get unioned together here, regardless of which structural position
 * they occur in. TS actually unions at covariant positions and intersects
 * at contravariant ones (e.g. multiple `infer` sites inside function
 * PARAMETERS get intersected, not unioned, because parameters are
 * contravariant). Getting that fully right needs each recursive call to
 * carry its current variance, threaded through every case below. Skipped
 * for now since single-occurrence infer (the overwhelming majority of real
 * uses) is unaffected by this simplification either way.
 */
function inferMatch<Kind>(checkType: Type<Kind>, pattern: Type<Kind>, bindings: Map<string, Type<Kind>>): boolean
{
    if (pattern.kind === "infer")
    {
        const existing = bindings.get(pattern.name);
        bindings.set(pattern.name, existing ? makeUnion(existing, checkType) : checkType);
        return true;
    }

    switch (pattern.kind)
    {
        case "primitive":
            return isPrim(checkType, pattern.name);

        case "native":
            return checkType.kind === "native" && checkType.native === pattern.native;

        case "function": {
            if (checkType.kind !== "function") return false;

            const patLast = pattern.parameters[pattern.parameters.length - 1];
            const patHasRest = !!patLast?.rest;
            const fixedLen = patHasRest ? pattern.parameters.length - 1 : pattern.parameters.length;

            if (!patHasRest && checkType.parameters.length !== pattern.parameters.length) return false;
            if (checkType.parameters.length < fixedLen) return false;

            for (let i = 0; i < fixedLen; i++)
                if (!inferMatch(checkType.parameters[i]!.type, pattern.parameters[i]!.type, bindings)) return false;

            if (patHasRest)
            {
                if (patLast!.type.kind === "infer")
                {
                    // `(...args: infer P) => ...` — P captures a TUPLE built
                    // from every remaining checkType param, not a single slot.
                    // This is exactly what Parameters<T> needs.
                    const restElems = checkType.parameters.slice(fixedLen).map(p => ({ type: p.type, optional: p.optional, rest: false }));
                    const tuple: TupleType<Kind> = { kind: "tuple", elements: restElems };
                    const existing = bindings.get(patLast!.type.name);
                    bindings.set(patLast!.type.name, existing ? makeUnion(existing, tuple) : tuple);
                }
                else
                {
                    // `(...args: any) => ...` (or any other fixed rest element
                    // type) — every remaining param just needs to match it.
                    for (let i = fixedLen; i < checkType.parameters.length; i++)
                        if (!inferMatch(checkType.parameters[i]!.type, patLast!.type, bindings)) return false;
                }
            }

            return inferMatch(checkType.returnType, pattern.returnType, bindings);
        }

        case "generic": {
            if (checkType.kind !== "generic") return false;
            if (!typesEqual(checkType.base, pattern.base)) return false;
            if (checkType.typeParams.length !== pattern.typeParams.length) return false;
            return checkType.typeParams.every((a, i) => inferMatch(a, pattern.typeParams[i]!, bindings));
        }

        case "tuple": {
            if (checkType.kind !== "tuple") return false;
            if (checkType.elements.length !== pattern.elements.length) return false;
            return checkType.elements.every((e, i) => inferMatch(e.type, pattern.elements[i]!.type, bindings));
        }

        case "typeRef": {
            if (checkType.kind !== "typeRef" || checkType.name !== pattern.name) return false;
            const pArgs = pattern.typeArgs ?? [];
            const cArgs = checkType.typeArgs ?? [];
            if (pArgs.length !== cArgs.length) return false;
            return pArgs.every((a, i) => inferMatch(cArgs[i]!, a, bindings));
        }

        case "class":
            return checkType.kind === "class" && checkType.name === pattern.name;

        // object / union / intersection / everything else: no descent, no
        // capture — just require structural equality. See doc comment above.
        default:
            return typesEqual(checkType, pattern);
    }
}

/** whether a type parameter is written anywhere in `type`; with `found`, collects the names of all of them there instead */
function containsTypeParam<Kind>(type: Type<Kind>, found?: Set<string>, seen: Set<object> = new Set()): boolean
{
    // (a hole in a type tree, left by a reference that could not be resolved yet: nothing to substitute)
    if (!type || seen.has(type)) return false;
    seen.add(type);

    switch (type.kind)
    {
        case "typeParam":
            return !found?.add(type.name); // (collected: go on with the others)
        case "infer": return false; // a binder site, not a reference — doesn't need external substitution
        case "predicate":
            return containsTypeParam(type.type, found, seen);
        case "primitive":
        case "native":
        case "literal":
        case "enum":
            return false;
        case "generic":
            return type.base && containsTypeParam(type.base, found, seen) || type.typeParams.some(a => containsTypeParam(a, found, seen));
        case "function":
            // a method whose return type is not inferred yet has none
            return type.parameters.some(p => p.type && containsTypeParam(p.type, found, seen)) || (!!type.returnType && containsTypeParam(type.returnType, found, seen));
        case "object":
            return [...type.properties.values()].some(p => containsTypeParam(p.type, found, seen))
                || type.callSignatures.some(s => containsTypeParam(s, found, seen))
                || (!!type.indexSignature && (containsTypeParam(type.indexSignature.keyType, found, seen) || containsTypeParam(type.indexSignature.valueType, found, seen)));
        case "class":
            return containsTypeParam(type.instanceType, found, seen) || containsTypeParam(type.staticType, found, seen)
                || type.constructors.some(c => containsTypeParam(c, found, seen));
        case "union":
        case "intersection":
            return type.members.some(m => containsTypeParam(m, found, seen));
        case "tuple":
            return type.elements.some(e => containsTypeParam(e.type, found, seen));
        case "typeRef":
            return !!type.typeArgs?.some(a => containsTypeParam(a, found, seen));
        case "conditional":
            return containsTypeParam(type.checkType, found, seen) || containsTypeParam(type.extendsType, found, seen)
                || containsTypeParam(type.trueType, found, seen) || containsTypeParam(type.falseType, found, seen);
        default:
            return false;
    }
}

/** Unions a set of resolved branches, dropping `never` and de-duplicating —
 *  same collapsing behavior TS applies after a distributive conditional. */
export function unionOf<Kind>(members: Type<Kind>[]): Type<Kind>
{
    const flattened = members.flatMap(m => m.kind === "union" ? m.members : [m]);
    const nonNever = flattened.filter(m => !isPrim(m, "never"));
    if (nonNever.length === 0) return neverType;

    const deduped: Type<Kind>[] = [];
    for (const m of nonNever)
        if (!deduped.some(d => typesEqual(d, m))) deduped.push(m);

    return deduped.length === 1 ? deduped[0]! : { kind: "union", members: deduped } as UnionType<Kind>;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

/** Substitute an array of types; returns the *same* array reference if unchanged. */
function substAll<Kind>(types: Type<Kind>[], env: Map<string, Type<Kind>>): Type<Kind>[]
{
    const result = types.map(t => subst(t, env));
    return result.every((t, i) => t === types[i]) ? types : result;
}

/**
 * Returns a new env with the given type-param names removed (shadowed).
 * If there is no overlap, the original Map is returned unchanged.
 */
function removeShadows<Kind>(env: Map<string, Type<Kind>>, params: TypeParam<Kind>[]): Map<string, Type<Kind>>
{
    if (params.length === 0) return env;
    const overlapping = params.filter(p => env.has(p.name));
    if (overlapping.length === 0) return env;   // no shadowing, fast path

    const inner = new Map(env);
    for (const p of overlapping) inner.delete(p.name);
    return inner;
}

function isArityCompatible<Kind>(fn: FunctionType<Kind>, argCount: number): boolean
{
    const required = fn.parameters.filter(p => !p.optional && !p.rest).length;
    const hasRest = fn.parameters.some(p => p.rest);
    const max = hasRest ? Infinity : fn.parameters.length;

    return argCount >= required && argCount <= max;
}

function isNumberType<Kind>(type: Type<Kind>): boolean
{
    return type?.kind === 'primitive' && type.name === 'number'
        || type?.kind === 'literal' && type.parent.kind === 'primitive' && type.parent.name === 'number';
}

/** `n` for a `number | undefined` or `number | null`, else `type` itself */
function presentNumber<Kind>(type: Type<Kind>): Type<Kind>
{
    if (type?.kind !== 'union')
        return type;
    const members = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
    return members.length === 1 && members.length < type.members.length && isNumberType(members[0]!) ? members[0]! : type;
}

/**
 * The overload of `functions` that takes `args`; unions are resolved member by member.
 */
export function findOverload<Kind, TFunc extends FunctionType<Kind>>(
    functions: TFunc[],
    ...args: Type<Kind>[]
): TFunc
{
    return findOverloadFor<Kind, TFunc>(functions, args);
}

/** `findOverload` with the arguments as an array (no call spread: the natively compiled dialect has none) */
export function findOverloadFor<Kind, TFunc extends FunctionType<Kind>>(
    functions: TFunc[],
    args: Type<Kind>[]
): TFunc
{
    // Phase 1 — cheap arity filter
    const candidates = functions.filter(f => isArityCompatible(f, args.length));

    // Phase 2 — type-check each candidate
    const matches = candidates
        .map(f => tryMatchCandidate(f, args))
        .filter((r): r is MatchResult<Kind, TFunc> => r !== null);

    if (matches.length === 0)
    {
        // arithmetic on a number that was not proven present (`if (n) n * 2`, or after an assignment): it is the number, and
        // an absent one converts at run time as in ECMAScript (NaN, or 0 for `null`)
        const present = args.map(presentNumber);
        if (present.some((type, index) => type !== args[index]) && present.every(isNumberType))
            return findOverloadFor<Kind, TFunc>(functions, present);
        for (let i = 0; i < args.length; i++)
        {
            if (args[i]?.kind == 'union')
            {
                const unionMembers = (args[i] as UnionType<Kind>).members;
                const unionOverload: (TFunc & Partial<Operator<Kind, ExpressionLite>>)[] = [];
                for (const member of unionMembers)
                {
                    const memberArgs: Type<Kind>[] = args.slice(0, i);
                    memberArgs.push(member);
                    for (const rest of args.slice(i + 1))
                        memberArgs.push(rest);
                    const found = findOverloadFor<Kind, TFunc>(functions, memberArgs) as TFunc & Partial<Operator<Kind, ExpressionLite>>;
                    if (!unionOverload.includes(found))
                        unionOverload.push(found);
                }

                let operator: (TFunc & Partial<Operator<Kind, ExpressionLite>>) | undefined = unionOverload[0];
                for (const current of unionOverload)
                {
                    if (!operator ||
                        operator.operator !== current.operator ||
                        operator.type !== current.type ||
                        operator.assignable !== current.assignable ||
                        operator.precedence !== current.precedence
                    )
                        operator = undefined;
                    else
                        operator = current;
                }
                if (!operator)
                {
                    throw new Error(`No operator could be found amongst "${unionOverload.map(op => op.operator)}"`);
                }

                return {
                    ...operator,
                    kind: 'function',
                    parameters: args.map((t, i) => ({ name: `arg${i}`, type: t })),
                    returnType: unionOf(unionOverload.map(o => o.returnType)),
                    //     replace(context: TypeInferenceContext<Kind>, left: ExpressionLite, right: ExpressionLite)
                    //     {
                    //         if (right)
                    //         {
                    //             return unionOverload.reduce((previous, current) => previous ? {
                    //                 type: ExpressionType.BinaryExpression,
                    //                 left: previous,
                    //                 operator: '&&',
                    //                 right: {
                    //                     left,
                    //                     right,
                    //                     operator: operator.operator,
                    //                 }
                    //             } : {
                    //                 type: ExpressionType.BinaryExpression,
                    //                 left: left,
                    //                 right: right,
                    //                 operator: operator.operator
                    //             }, undefined as ExpressionLite | undefined)!;
                    //         }
                    //         debugger;
                    //         throw new Error('Not supported');
                    //     }
                };
            }
        }
        throw new Error(`OverloadNotFoundError ${JSON.stringify(functions.map(formatType))}:}
    ${JSON.stringify(args.map(formatType))}`);
    }
    // Phase 3 — pick the most specific one. On a raw score tie, prefer the
    // candidate that needed fewer inferred type params: an unconstrained
    // type param always scores Exact against whatever it gets inferred to
    // (it's inferred to be exactly the argument, then trivially equals it),
    // so a fully generic overload will tie with — or even beat — a more
    // specific one that also matches, purely because inference can't score
    // worse than a perfect match. Preferring lower genericity on ties is
    // what breaks that: it's the same rule TS uses (non-generic overload
    // wins over a generic one that also applies).
    // Still tied: a primitive parameter (`string`) beats the class wrapper of it (`String`).
    const classParameters = (f: TFunc): number => f.parameters.filter(p => p.type.kind === 'class').length;
    matches.sort((a, b) => b.totalScore - a.totalScore || a.genericity - b.genericity || classParameters(a.fn) - classParameters(b.fn));

    if (matches.length > 1
        && matches[0]!.totalScore === matches[1]!.totalScore
        && matches[0]!.genericity === matches[1]!.genericity
        && classParameters(matches[0]!.fn) === classParameters(matches[1]!.fn))
    {
        // the same operator declared for several operand types that all accept the arguments (`!` on `any`):
        // the one with an `emit` hook (the general JS-truthiness one) wins, else the first
        const tied = matches.filter(m => m.totalScore === matches[0]!.totalScore && m.genericity === matches[0]!.genericity);
        const operatorOf = (m: { fn: TFunc }) => (m.fn as TFunc & Partial<Operator<Kind, ExpressionLite>>).operator;
        if (operatorOf(tied[0]!) && tied.every(m => operatorOf(m) === operatorOf(tied[0]!)))
            return (tied.find(m => (m.fn as { emit?: unknown }).emit) ?? tied[0]!).fn;
        throw new Error(`AmbiguousOverloadError: ${JSON.stringify(matches.map(m => formatType(m.fn)))}
    ${args.map(formatType)}`);
    }

    return matches[0]!.fn;
}

/**
 * Binary-operator-specific resolution wrapper around findOverload: on a
 * forward-direction failure, retries with operands swapped among
 * COMMUTATIVE candidates only — this is what makes `undefined === u32`
 * resolve without needing to declare both operand orders for every
 * comparison operator. Swaps the actual expressions too, not just the
 * types passed to findOverload, so whatever consumes the match (codegen,
 * an operator's `replace`) still gets `left`/`right` bound to the
 * parameters the matched declaration was written against.
 *
 * "Commutative" here isn't textbook algebraic commutativity (that assumes
 * both operands share a domain) — it just means "argument order at the
 * call site doesn't matter for finding a match," which is exactly what you
 * need for an operator like `===` whose two declared params can have
 * different types (`T` and `undefined`).
 */
// findBinaryOperator was removed — commutative operators now register a
// mirror-image overload directly in OperatorRegistry (see operator-registry.ts),
// so plain findOverload already sees both orientations as ordinary candidates
// in one call. That's not just simpler than the try/catch retry this used to
// do — it fixes a real bug the retry had: it only tried the swapped direction
// when the forward direction failed OUTRIGHT, so a mediocre forward match
// would win even when the swapped direction scored better. Registering both
// orientations up front lets the normal scoring/tie-break logic pick
// whichever genuinely fits, instead of "forward wins if it matches at all."

export function formatType(t: Type<any> | TypeParam<any> | undefined): string
{
    if (!t)
        return '"undefined type"';
    switch (t.kind)
    {
        case "class":
        case "enum":
        case "infer":
            return t.kind + ' ' + t.name;
        case "native":
            return t.kind + ' ' + t.native.kind;
        case "predicate":
            return `${t.paramName} is ${formatType(t.type)}`
        case 'narrow':
            return `x is narrowed ${formatType(t.of)}`;
        // return `x is ${formatType(t.checkType)} ? ${formatType(t.trueType)} : ${formatType(t.falseType)}`
        case "conditional":
            return `${formatType(t.checkType)} extends ${formatType(t.extendsType)} ? ${formatType(t.trueType)} : ${formatType(t.falseType)}`
        case "function":
            if ('type' in t)
            {
                const op = t as Operator<any, ExpressionLite>;
                switch (t.type)
                {
                    case "infix":
                        if (op.parameters.length === 2)
                            return `${formatType(op.parameters[0]!.type)} ${op.operator} ${formatType(op.parameters[1]!.type)}`;
                        break;
                    case "prefix":
                        if (op.parameters.length === 1)
                            return `${op.operator}`;
                        break;
                    case "suffix":
                        if (op.parameters.length === 1)
                            return `${formatType(op.parameters[0]!.type)}${op.operator}`;
                        break;
                }
            }
            if (t.typeParams?.length)
                return `<${t.typeParams.map(t => formatType(t)).join(', ')}>(${t.parameters.map(t => (t.rest ? '...' : '') + t.name + (t.optional ? '?' : '') + ':' + formatType(t.type)).join(', ')}) => ${formatType(t.returnType)}`
            return `(${t.parameters.map(t => (t.rest ? '...' : '') + t.name + (t.optional ? '?' : '') + ':' + formatType(t.type)).join(', ')}) => ${formatType(t.returnType)}`
        case "generic":
            return `${t.kind} ${formatType(t.base)}<${t.typeParams.map(formatType).join(', ')}>`
        case "intersection":
            return `(${t.members.map(formatType).join(' & ')})`;
        case "literal":
            return formatType(t.parent) + '=' + t.value;
        case "object":
            return `{${Array.from(t.properties.entries().map(([k, p]) => `${String(k)}:${formatType(p.type)}`)).join(', ')}}`
        case "primitive":
            return t.name;
        case "tuple":
            return `[${Array.from(t.elements.entries().map(([k, p]) => k + ':' + formatType(p.type))).join(', ')}]`
        case "typeParam":
            if (t.constraint && t.default)
                return `${t.name} extends ${formatType(t.constraint)} = ${formatType(t.default)}`;
            else if (t.constraint)
                return `${t.name} extends ${formatType(t.constraint)}`;
            else
                return `${t.name}`;

        case "typeRef":
            if (t.modulePath)
                return `import(${t.modulePath}).${t.name}`;
            if (t.base && t.typeArgs?.length)
                return `${formatType(t.base)}<${t.typeArgs.map(formatType).join(', ')}>`
            if (t.base)
                return `~${formatType(t.base)}`;
            return '~' + t.name
        case "union":
            return `(${t.members.map(formatType).join(' | ')})`;
    }
}

// a process compiling several programs puts these back between them (`compilation-state.ts`)
registerCompilationState(nestedMapState(_classSpecializationCache));
registerCompilationState(nestedMapState(_functionSpecializationCache));
