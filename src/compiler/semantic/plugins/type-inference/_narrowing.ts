 // ════════════════════════════════════════════════════════════════════
//  Narrowing
//  Structurally, narrowing IS union filtering — the same operation
//  Mandatory<T>/Excludes<T,U> already do, just expressed directly rather
//  than through a ConditionalType. `x === undefined` narrows the true
//  branch to "the member(s) equal to undefined" and the false branch to
//  "everything else" — that's exactly what these two helpers compute.
//
//  Narrowing now travels AS the expression's own Type (via NarrowType,
//  see _types.ts) rather than through a side-channel fact queue. An
//  operator's `narrow` hook returns a NarrowType (via wrapNarrow below) —
//  or undefined if nothing to narrow — and the walker sets that directly
//  as the expression's type. Consumers that just want the real value type
//  call `widen()`; consumers that want the narrowing implications call
//  `factsOf()`.
// ════════════════════════════════════════════════════════════════════

import type { ExpressionLite } from "../../../../parser/expressions/expression.js";
import type { Statement } from "../../../../parser/statements/index.js";
import type { ISemanticContext } from "../../../../shared/ISemanticContext.js";
import { i1 } from "../../../plugins/ecmascript-base/i1.js";
import { excludeFromUnion, isAssignableTo, pickFromUnion, typesEqual, unionOf } from "./_type-match.js";
import { booleanType, BuiltInTypes, neverType, numberType, stringType, undefinedType, unknownType, type Operator, type Type } from "./_types.js";

/** `undefined === x` / `null !== x`: `x` is absent, or is not. Against any other value nothing is known of `x` from it */
function comparedToAbsent(negated: boolean, other: Type<any> | undefined, type: Type<any> | undefined, key: PropertyKey | undefined): Type<any> | undefined
{
    if (!key || !type || other?.kind !== 'primitive' || other.name !== 'undefined' && other.name !== 'null')
        return undefined;
    return { kind: 'narrow', of: type, facts: [absenceFact(key, type, negated)] };
}

/** `a.k === 'lit'` / `'lit' === a.k` -> discriminant fact on `a` (see discriminantFact) */
export function discriminantNarrow(
    negated: boolean, leftType: Type<any> | undefined, rightType: Type<any> | undefined,
    leftKey: PropertyKey | undefined, rightKey: PropertyKey | undefined,
    lookup?: (key: string) => Type<any> | undefined, resolve?: (t: Type<any>) => Type<any> | undefined,
): Type<any> | undefined
{
    if (!lookup || !resolve) return undefined;
    const typeofFact = typeofNarrowFact(negated, leftKey, rightType, lookup, resolve) ?? typeofNarrowFact(negated, rightKey, leftType, lookup, resolve);
    if (typeofFact) return { kind: 'narrow', of: booleanType, facts: [typeofFact] };
    const attempt = (key: PropertyKey | undefined, lit: Type<any> | undefined) =>
    {
        if (typeof key !== 'string' || lit?.kind !== 'literal') return undefined;
        const dot = key.lastIndexOf('.');
        if (dot <= 0) return undefined;
        // `a?.k === 'lit'`: the key reads `a?.k`, the narrowed value is `a`
        const baseKey = key.slice(0, dot).replace(/\?$/, '');
        return discriminantFact(baseKey, lookup(baseKey), key.slice(dot + 1), lit, resolve, negated);
    };
    const fact = attempt(leftKey, rightType) ?? attempt(rightKey, leftType);
    return fact ? { kind: 'narrow', of: booleanType, facts: [fact] } : undefined;
}

/** the `typeof` tag a member of a union has (undefined when it is not statically known) */
function typeofTag(member: Type<any>, resolve?: (t: Type<any>) => Type<any> | undefined): string | undefined
{
    switch (member.kind)
    {
        case 'primitive':
            return ['string', 'number', 'boolean', 'bigint', 'undefined'].includes(member.name) ? member.name : member.name === 'null' ? 'object' : undefined;
        case 'literal': return typeofTag(member.parent, resolve);
        // a declared `string` is the `String` class: it is still a string for `typeof`
        case 'class': return member.name === 'String' ? 'string' : 'object';
        case 'object': case 'tuple': return 'object';
        case 'function': return 'function';
        // a named type (`PhaseName`, `Config<X>`): the tag of what it stands for, when it is already resolved
        case 'typeRef': { const resolved = member.base ?? resolve?.(member); return resolved && resolved !== member ? typeofTag(resolved, resolve) : undefined; }
        // a union of one tag (`'a' | 'b'`)
        case 'union': {
            const tags = new Set(member.members.map(candidate => typeofTag(candidate, resolve)));
            return tags.size === 1 ? [...tags][0] : undefined;
        }
        default: return undefined;
    }
}

/** `typeof x === 'tag'` (the key of a `typeof x` operand is `typeof:` + the key of `x`) on a union -> the members with that tag */
function typeofNarrowFact(negated: boolean, key: PropertyKey | undefined, tag: Type<any> | undefined, lookup: (key: string) => Type<any> | undefined, resolve?: (t: Type<any>) => Type<any> | undefined): NarrowingFact<any> | undefined
{
    if (typeof key !== 'string' || !key.startsWith('typeof:') || tag === undefined || tag.kind !== 'literal') return undefined;
    const tagValue = (tag as { value?: unknown }).value;
    if (typeof tagValue !== 'string') return undefined;
    const operandKey = key.slice(7);
    let current = lookup(operandKey);
    // `unknown`/`any` narrows to the primitive a typeof tag names (the false branch stays as it was)
    if (current?.kind === 'primitive' && (current.name === 'unknown' || current.name === 'any'))
    {
        const primitive = ({ string: stringType, number: numberType, boolean: booleanType } as Record<string, Type<any> | undefined>)[tagValue];
        if (!primitive) return undefined;
        return negated ? { key: operandKey, whenTrue: current, whenFalse: primitive } : { key: operandKey, whenTrue: primitive, whenFalse: current };
    }
    // a property declared with a generic alias (`name: Target<T>`) reads as a reference to it: narrow the union it stands for
    for (let guard = 0; current?.kind === 'typeRef' && guard < 4; guard++)
        current = current.base ?? resolve?.(current);
    if (current?.kind !== 'union') return undefined;
    const matching = current.members.filter(member => typeofTag(member, resolve) === tagValue);
    const rest = current.members.filter(member => typeofTag(member, resolve) !== tagValue);
    if (!matching.length || current.members.some(member => typeofTag(member, resolve) === undefined)) return undefined;
    const pick = (members: Type<any>[]): Type<any> => members.length === 1 ? members[0]! : { kind: 'union', members };
    const whenTrue = pick(matching);
    const whenFalse = rest.length ? pick(rest) : neverType;
    return negated ? { key: operandKey, whenTrue: whenFalse, whenFalse: whenTrue } : { key: operandKey, whenTrue, whenFalse };
}

export const narrowingOperators: Operator<any, ExpressionLite>[] = [
    {
        operator: 'keyof',
        tokenType: 'keyword',
        type: 'prefix',
        parsingModes: ['type', 'type-definition'],
        associativity: 'right',
        precedence: 45,
        parameters: [{
            name: 'operand',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        kind: 'function',
        // in a type position `keyof T` is a type: property names, approximated by string | number. A queried value (`keyof typeof table`) is kept,
        // for `resolveTypeQuery` to narrow the approximation once the value is known
        parse: (_context: unknown, operand: unknown) => ({ kind: 'union', members: [stringType, numberType], keyOf: (operand as { typeQuery?: boolean } | undefined)?.typeQuery ? operand : undefined }) as never,
        // shortCircuit: 'whenTrue',
        returnType: {
            kind: 'union', members: [stringType, numberType, booleanType]
        },// { kind: 'conditional', checkType: { kind: 'typeRef', name: 'T' }, extendsType: undefinedType, trueType: undefinedType, falseType: { kind: 'typeRef', name: 'T' } },
        narrow: (leftType, rightType, _leftKey, rightKey) =>
        {
            switch (leftType.kind)
            {
                case "object":
                    return {
                        kind: 'tuple', elements:
                            Array.from(leftType.properties.keys().map(k => ({ kind: 'literal', value: k, type: typeof k === 'string' ? stringType : typeof k === 'number' ? numberType : unknownType })))
                    }
                case "class":
                case "conditional":
                case "enum":
                case "function":
                case "generic":
                case "infer":
                case "intersection":
                case "literal":
                case "narrow":
                case "native":
                case "predicate":
                case "primitive":
                case "tuple":
                case "typeParam":
                case "typeRef":
                case "union":
                    return leftType;
            }
        },
        // replace(context, left, right)
        // {
        //     const newBinary = { type: 'binary', left, right, operator: '===' };

        //     context.setType(newBinary, {kind:'narrow', })

        //     return newBinary;
        // }
        // narrow: (leftType, _rightType, leftKey) => leftKey ? absenceFact(leftKey, leftType, false) : undefined,
    }, {
        operator: '===',
        tokenType: 'operator',
        type: 'infix',
        associativity: 'left',
        parsingModes: ['expressions'],
        precedence: 45,
        parameters: [{
            name: 'left',
            type: undefinedType,
            optional: false,
            rest: false
        }, {
            name: 'right',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        commutative: true,
        associative: true,
        distributive: false,
        kind: 'function',
        // shortCircuit: 'whenTrue',
        returnType: {
            kind: 'intersection', members: [i1, booleanType]
        },// { kind: 'conditional', checkType: { kind: 'typeRef', name: 'T' }, extendsType: undefinedType, trueType: undefinedType, falseType: { kind: 'typeRef', name: 'T' } },
        narrow: (leftType, rightType, leftKey, rightKey, lookup, resolve) => discriminantNarrow(false, leftType, rightType, leftKey, rightKey, lookup, resolve) ?? comparedToAbsent(false, leftType, rightType, rightKey),
        // replace(context, left, right)
        // {
        //     const newBinary = { type: 'binary', left, right, operator: '===' };

        //     context.setType(newBinary, {kind:'narrow', })

        //     return newBinary;
        // }
        // narrow: (leftType, _rightType, leftKey) => leftKey ? absenceFact(leftKey, leftType, false) : undefined,
    },
    {
        operator: '!==',
        tokenType: 'operator',
        type: 'infix',
        associativity: 'left',
        parsingModes: ['expressions'],
        precedence: 45,
        parameters: [{
            name: 'left',
            type: undefinedType,
            optional: false,
            rest: false
        }, {
            name: 'right',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        commutative: true,
        associative: true,
        distributive: false,
        kind: 'function',
        returnType: {
            kind: 'intersection', members: [i1, booleanType]
        },
        narrow: (leftType, rightType, leftKey, rightKey, lookup, resolve) => discriminantNarrow(true, leftType, rightType, leftKey, rightKey, lookup, resolve) ?? comparedToAbsent(true, leftType, rightType, rightKey),
    },
    {
        operator: '>',
        tokenType: 'operator',
        type: 'infix',
        associativity: 'left',
        parsingModes: ['expressions'],
        precedence: 50,
        parameters: [{
            name: 'left',
            type: undefinedType,
            optional: false,
            rest: false
        }, {
            name: 'right',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        commutative: true,
        associative: true,
        distributive: false,
        kind: 'function',
        returnType: BuiltInTypes.false,
        // narrow: (leftType, _rightType, leftKey) => leftKey ? absenceFact(leftKey, leftType, false) : undefined,
    },
    {
        operator: '>=',
        tokenType: 'operator',
        type: 'infix',
        associativity: 'left',
        parsingModes: ['expressions'],
        precedence: 50,
        parameters: [{
            name: 'left',
            type: undefinedType,
            optional: false,
            rest: false
        }, {
            name: 'right',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        commutative: true,
        associative: true,
        distributive: false,
        kind: 'function',
        returnType: booleanType,
        narrow: (leftType, rightType, leftKey, rightKey) => rightKey ? wrapNarrow(rightType, [absenceFact(rightKey, rightType!, false)]) : undefined,
    },
    {
        operator: '<',
        tokenType: 'operator',
        type: 'infix',
        associativity: 'left',
        parsingModes: ['expressions'],
        precedence: 50,
        parameters: [{
            name: 'left',
            type: undefinedType,
            optional: false,
            rest: false
        }, {
            name: 'right',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        commutative: true,
        associative: true,
        distributive: false,
        kind: 'function',
        returnType: BuiltInTypes.false,
        // narrow: (leftType, _rightType, leftKey) => leftKey ? absenceFact(leftKey, leftType, false) : undefined,
    },
    {
        operator: '<=',
        tokenType: 'operator',
        type: 'infix',
        associativity: 'left',
        parsingModes: ['expressions'],
        precedence: 50,
        parameters: [{
            name: 'left',
            type: undefinedType,
            optional: false,
            rest: false
        }, {
            name: 'right',
            type: { kind: 'typeParam', name: 'T' },
            optional: false,
            rest: false
        }],
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        commutative: true,
        associative: true,
        distributive: false,
        kind: 'function',
        returnType: { kind: 'conditional', checkType: { kind: 'typeParam', name: 'T' }, extendsType: undefinedType, trueType: BuiltInTypes.true, falseType: BuiltInTypes.false },
        // narrow: (leftType, _rightType, leftKey) => leftKey ? absenceFact(leftKey, leftType, false) : undefined,
    },
]

/** `x instanceof C` true-branch: keep union members assignable to `target`.
 *  Falls back to `target` itself if nothing in the union qualifies (the
 *  static type may just not be precise enough to express the narrowing —
 *  still sound, just less informative than filtering an existing member). */
function narrowToAssignable<Kind>(type: Type<Kind>, target: Type<Kind>): Type<Kind>
{
    const members = type.kind === "union" ? type.members : [type];
    const kept = members.filter(m => isAssignableTo(m, target));
    return kept.length ? unionOf(kept) : target;
}

/** `x instanceof C` false-branch: only prune a member that's an EXACT match
 *  for `target` — pruning anything merely *assignable* to target would be
 *  unsound (a member that's a broader supertype could still, at runtime,
 *  not be `target` specifically, so it must stay in the false branch). */
function excludeExactMatch<Kind>(type: Type<Kind>, target: Type<Kind>): Type<Kind>
{
    const members = type.kind === "union" ? type.members : [type];
    return unionOf(members.filter(m => !typesEqual(m, target)));
}

/**
 * A single narrowing fact about one variable/reference: what its type is
 * known to be if the producing expression evaluates true, and (where
 * computable) false. Plugins that recognize a narrowing-worthy shape while
 * inferring THEMSELVES (a `!==` comparison, `instanceof`, a call to a
 * function with a predicate return type, `!`) return these wrapped via
 * `wrapNarrow(...)` from their `narrow` hook. Nothing here needs to
 * re-detect what kind of expression produced a fact — that's the whole
 * point: generation stays local to the operator that already knows its own
 * shape, application is generic and shape-agnostic.
 */
export interface NarrowingFact<Kind>
{
    key: PropertyKey;
    whenTrue: Type<Kind>;
    whenFalse: Type<Kind>;
}

/** For `x === undefined` / `x !== undefined` (null included) — call from
 *  whichever operator's `narrow` hook handles that comparison, once it
 *  already knows `key` is the narrowable side and `currentType` is its
 *  type before narrowing. */
export function absenceFact<Kind>(key: PropertyKey, currentType: Type<Kind>, negated: boolean): NarrowingFact<Kind>
{
    const excluded = excludeFromUnion(currentType, undefinedType as Type<Kind>);
    const picked = pickFromUnion(currentType, undefinedType as Type<Kind>);
    return negated
        ? { key, whenTrue: excluded, whenFalse: picked }
        : { key, whenTrue: picked, whenFalse: excluded };
}

/** For `x instanceof C` — call from the instanceof operator's `narrow`
 *  hook once it has `classType` resolved. */
export function instanceOfFact<Kind>(key: string, currentType: Type<Kind>, classType: Type<Kind>): NarrowingFact<Kind>
{
    return {
        key,
        whenTrue: narrowToAssignable(currentType, classType),
        whenFalse: excludeExactMatch(currentType, classType),
    };
}

/** For `x.k === 'lit'` where `x` is a union of object types: keeps the members whose `k` can be `lit`
 *  (whenTrue) and drops the members whose `k` is exactly `lit` (whenFalse). `resolve` expands named
 *  references (aliases, interfaces). Returns undefined when `x` is not such a union. */
export function discriminantFact<Kind>(
    key: string, baseType: Type<Kind> | undefined, prop: string, literal: Type<Kind>,
    resolve: (t: Type<Kind>) => Type<Kind> | undefined, negated: boolean,
): NarrowingFact<Kind> | undefined
{
    if (!baseType || literal.kind !== 'literal') return undefined;
    const base = resolve(baseType) ?? baseType;
    if (base.kind !== 'union') return undefined;
    const propOf = (m: Type<Kind>): Type<Kind> | undefined =>
    {
        const r = resolve(m) ?? m;
        if (r.kind === 'object') return r.properties.get(prop)?.type;
        if (r.kind === 'class') return r.instanceType.properties.get(prop)?.type;
        return undefined;
    };
    // `A | undefined` where `A` is itself a union alias: the members of the nested unions count as members
    const flatten = (members: Type<Kind>[], depth: number): Type<Kind>[] => members.flatMap(member =>
    {
        const resolved = resolve(member) ?? member;
        return resolved.kind === 'union' && depth < 8 ? flatten(resolved.members, depth + 1) : [member];
    });
    const flatMembers = flatten(base.members, 0);
    const maybe: Type<Kind>[] = [], notExact: Type<Kind>[] = [];
    for (const m of flatMembers)
    {
        // `undefined` / `null` have no `kind`: reading it would throw, so a matching case body cannot be looking at one
        const resolved = resolve(m) ?? m;
        if (resolved.kind === 'primitive' && (resolved.name === 'undefined' || resolved.name === 'null' || resolved.name === 'void')) { notExact.push(m); continue; }
        const pt = propOf(m);
        if (!pt) { maybe.push(m); notExact.push(m); continue; }
        const exact = pt.kind === 'literal' && pt.value === literal.value;
        const possible = exact || (pt.kind === 'union' && pt.members.some(x => x.kind === 'literal' && x.value === literal.value))
            || (pt.kind !== 'literal' && pt.kind !== 'union');
        if (possible) maybe.push(m);
        if (!exact) notExact.push(m);
    }
    if (maybe.length === flatMembers.length && notExact.length === flatMembers.length) return undefined;
    const pick = (ms: Type<Kind>[]): Type<Kind> => ms.length === 1 ? ms[0]! : ms.length ? { kind: 'union', members: ms } : { kind: 'primitive', name: 'never' } as Type<Kind>;
    return negated
        ? { key, whenTrue: pick(notExact), whenFalse: pick(maybe) }
        : { key, whenTrue: pick(maybe), whenFalse: pick(notExact) };
}

/** For a call to a function whose returnType is a PredicateType (`x is T`).
 *  whenFalse is genuinely unknown for a general predicate (it only asserts
 *  what's true when it returns true) — "no change" (the current type) is
 *  the sound default here, not a guess. */
export function predicateFact<Kind>(key: string, currentType: Type<Kind>, narrowedType: Type<Kind>): NarrowingFact<Kind>
{
    return { key, whenTrue: narrowedType, whenFalse: currentType };
}

/** Swaps whenTrue/whenFalse on every fact — for `!`: read the operand's own
 *  facts (via factsOf on its type) and invert them into this `!` expression's
 *  own facts. Preserves however many independent facts the operand carried;
 *  a compound `!(x instanceof Foo && y != null)` still narrows both x and y. */
export function invertFacts<Kind>(facts: NarrowingFact<Kind>[]): NarrowingFact<Kind>[]
{
    return facts.map(f => ({ key: f.key, whenTrue: f.whenFalse, whenFalse: f.whenTrue }));
}

/** Wraps a value type together with the facts its evaluation implies, as a
 *  NarrowType. Returns `of` unwrapped when there are no facts, so operators
 *  and walkers that never narrow anything don't have to special-case this —
 *  every plain (non-narrowing) result just passes straight through. */
export function wrapNarrow<Kind>(of: Type<Kind> | undefined, facts: NarrowingFact<Kind>[]): Type<Kind> | undefined
{
    if (!of || !facts.length) return of;
    return { kind: 'narrow', of, facts };
}

/** Unwraps to the real value type — call this anywhere you want "what type
 *  IS this expression", as opposed to "what does it narrow". Safe to call
 *  on a type that was never wrapped; returns it unchanged. */
export function widen<Kind>(type: Type<Kind> | undefined): Type<Kind> | undefined
{
    return type?.kind === 'narrow' ? type.of : type;
}

/** Extracts the facts array from a (possibly-wrapped) type, or [] if this
 *  type doesn't carry any narrowing. */
export function factsOf<Kind>(type: Type<Kind> | undefined): NarrowingFact<Kind>[]
{
    return type?.kind === 'narrow' ? type.facts : [];
}

/**
 * Registers the `side` (whenTrue or whenFalse) of every fact into a fresh
 * scope for `node`, shadowing whatever's in the enclosing scope for its
 * duration. Caller is responsible for walking `node` and then calling
 * context.exitScope(node) — kept separate so the walker call in between
 * runs with the narrowed types actually in effect. Used identically by
 * `&&` (whenTrue on the right operand), `||` (whenFalse), `if` (whenTrue on
 * the then-branch, whenFalse on the else-branch/post-guard-clause code),
 * and ternary — none of them need to know what produced the facts.
 *
 * ADAPT: `context`'s shape here is a minimal structural guess
 * (enterScope/registerVariable/getVariable) — adjust to your actual
 * TypeInferenceContext interface if the method names differ.
 */
export function applyFacts<Kind>(
    context: ISemanticContext<Kind>,
    node: ExpressionLite | Statement,
    facts: NarrowingFact<Kind>[],
    side: "whenTrue" | "whenFalse",
): void
{
    context.enterScope(node);
    for (const fact of facts)
    {
        const existing = context.lookupVariable(fact.key);
        context.registerVariable({
            name: fact.key,
            type: fact[side],
            declaredType: existing?.declaredType ?? existing?.type,
            mutable: existing?.mutable ?? false,
            exported: false,
        });
    }
}