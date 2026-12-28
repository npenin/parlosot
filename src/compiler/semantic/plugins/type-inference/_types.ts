import type { TokenType } from "../../../../shared/token-type.js";
import { i32Type, jsValueType, u32Type, u8Type, type LLVMIRType } from "../../../../llvm-adapter/llvm-ir-ast.js";
import { i16Type, u16Type, i64Type, u64Type, f32Type, f64Type } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ExpressionLite } from "../../../../parser/expressions/index.js";
import type { VariableDeclarationTarget } from "../../../../parser/statements/index.js";
import type { PhaseName, PipelineContext } from "../../../../pipeline/index.js";
import type { Located, MaybeLocated } from "../../../../shared/extensions.js";
import type { TypeInferenceContext } from "../type-inference.js";
import type { NarrowingFact } from "./_narrowing.js";

// ─── Primitive types ───────────────────────────────────────────────
export type PrimitiveKind = 'regex' | "number" | "string" | "boolean" | "void" | 'bigint' | "null" | "undefined" | "never" | "unknown" | "any";

export interface PrimitiveType
{
    kind: "primitive";
    name: PrimitiveKind;
    tokenType?: keyof typeof TokenType
}

export interface NativeType<NativeKind>
{
    kind: "native";
    native: NativeKind;
    tokenType?: keyof typeof TokenType
    // members?: Map<string | number | Symbol, PropertyDescriptor<Type<NativeKind>>>;
    // constructors?: FunctionType<NativeKind>[];
}

export const numberType: PrimitiveType = { kind: 'primitive', name: 'number' }
export const stringType: PrimitiveType = { kind: 'primitive', name: 'string' }
export const regexType: PrimitiveType = { kind: 'primitive', name: 'regex' }
export const booleanType: PrimitiveType = { kind: 'primitive', name: 'boolean' }
export const voidType: PrimitiveType = { kind: 'primitive', name: 'void' }
export const bigIntType: PrimitiveType = { kind: 'primitive', name: 'bigint' }
export const nullType: PrimitiveType = { kind: 'primitive', name: 'null' }
export const undefinedType: PrimitiveType = { kind: 'primitive', name: 'undefined', tokenType: 'constant' }
export const neverType: PrimitiveType = { kind: 'primitive', name: 'never' }
export const unknownType: PrimitiveType = { kind: 'primitive', name: 'unknown' }
export const anyType: PrimitiveType = { kind: 'primitive', name: 'any' }

export type IndirectType = { kind: 'indirect', from: string };

// ─── Literal types ─────────────────────────────────────────────────
export interface LiteralType<NativeKind>
{
    kind: "literal";
    parent: PrimitiveType | NativeType<NativeKind>;
    value: string | number | boolean | RegExp;
    tokenType?: keyof typeof TokenType;
}

// ─── Object / interface types ──────────────────────────────────────
export interface ObjectType<NativeKind>
{
    kind: "object";
    properties: Map<string | number | Symbol, PropertyDescriptor<NativeKind>>;
    callSignatures: FunctionType<NativeKind>[];
    indexSignature?: { keyType: Type<NativeKind>; valueType: Type<NativeKind>; keyPrefix?: string } | undefined;
}

export interface PropertyDescriptor<NativeKind>
{
    type: Type<NativeKind>;
    optional: boolean;
    readonly: boolean;
}

// ─── Function types ────────────────────────────────────────────────
export interface FunctionType<NativeKind>
    extends Partial<GenericType<NativeKind>>
{
    kind: "function";
    parameters: ParamDescriptor<NativeKind>[];
    returnType: Type<NativeKind>;
}

export function isType(t: unknown): t is Type<any>
{
    return typeof t === 'object' && !!t && 'kind' in t && typeof t.kind === 'string';
}

type TokenTypes = keyof typeof TokenType | (keyof typeof TokenType)[];

export type BaseOperator<TNativeKind, TCombine extends MaybeLocated> = {
    [phase in Exclude<PhaseName, 'emit'>]?: <T extends TCombine>(context: PipelineContext<phase>, ...args: T[]) => T
} & {
    emit?(context: PipelineContext<'emit'>, value: unknown, expression?: unknown, options?: unknown): unknown
} & {
    operator: string,
    tokenType: TokenTypes,
    replace?(context: TypeInferenceContext<Type<TNativeKind>>, ...args: ExpressionLite[]): ExpressionLite,
    /** the result is of the type of the left operand, as it was written (`pointer + count` is the pointer's own `RawPointer<T>`) */
    resultIsLeft?: boolean,
    /** infix operators, at type inference: around the typing of the right operand (`=` gives it the type of the target) */
    beforeRight?(context: TypeInferenceContext<any>, expression: any): void,
    afterRight?(context: TypeInferenceContext<any>, expression: any): void,
    /** converts the operands to what the chosen overload takes, before the implicit casts (`'a' + n`) */
    convertOperands?(context: TypeInferenceContext<any>, expression: any): void,
    /** the type of the result when it is not `returnType`; the operands then stay as they are, not cast to the parameters */
    resultType?(context: TypeInferenceContext<any>, expression: any): Type<any> | undefined,
    // combine?<T extends TCombine>(...args: T[]): T,
    precedence: number,
    parsingModes: string[],
    follow?: RegExp,
    assignable?: boolean,
    appliesTo?(previous: MaybeLocated): boolean,
    /** an extra type-time gate: the overload is a candidate only for operand types it accepts (e.g. only when one is `any`) */
    acceptsArguments?(argumentTypes: Type<TNativeKind>[]): boolean,
    // Shared across EVERY operator kind — infix, prefix, etc. Takes the
    // operand type(s) (already-widened value types, or a NarrowType if the
    // caller wants this operator to see an existing narrowing — see boolean.ts's
    // `!` for that case) and returns a NarrowType (or undefined if this
    // evaluation doesn't imply anything about operand types). rightType/rightKey
    // are optional since unary operators only ever pass one operand.
    narrow?(
        leftType: Type<TNativeKind>, rightType: Type<TNativeKind> | undefined,
        leftKey: PropertyKey | undefined, rightKey: PropertyKey | undefined,
        /** type of a narrowable key (`x`); undefined if unknown */
        lookup?: (key: string) => Type<TNativeKind> | undefined,
        /** expands a named reference (alias, interface) */
        resolve?: (t: Type<TNativeKind>) => Type<TNativeKind> | undefined,
    ): Type<TNativeKind> | undefined,
} & FunctionType<TNativeKind> & ExpressionLite;

export type ImplicitOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'implicit'
}

export type ExplicitOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'explicit'
}
export type PrefixOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'prefix',
    associativity: 'right',
}
export type TernaryOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'ternary',
    associativity: Associativity,
}
export type DelimitedOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'delimited',
    associativity: 'left',
    /** what must follow the operator's last delimiter for it to apply (`TypedArray<u8>;` is an instantiation, `a < b && c > d` is not) */
    after?: RegExp,
    // combine<T extends TCombine>(...args: T[]): T,
}
export type SuffixOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'suffix',
    associativity: 'left',
}

export type Associativity = 'left' | 'right';

export type InfixOperator<TNativeKind, TCombine extends MaybeLocated> = BaseOperator<TNativeKind, TCombine> & {
    type: 'infix',
    commutative?: boolean,
    associative?: boolean,
    distributive?: boolean,
    transitive?: boolean,
    precedence: number,
    associativity: Associativity,
    parsingModes: string[],
    // Marks &&/||-shaped operators: which polarity of the LEFT operand's
    // facts should be applied as the environment for inferring the RIGHT
    // operand, since a false-&&-left (or true-||-left) never evaluates it.
    // Purely an evaluation-order hint — narrowing content itself is still
    // produced by `narrow` (inherited from BaseOperator) if the operator
    // has one, or (for &&/||) simply by the walker concatenating left's and
    // right's own facts, since neither needs to invent anything new.
    // `??`: the right operand only runs when the left one is absent, which says nothing about its value (no facts)
    shortCircuit?: 'whenTrue' | 'whenFalse' | 'whenNullish',
}

export type Operator<TNativeKind, TCombine extends MaybeLocated = ExpressionLite> =
    ImplicitOperator<TNativeKind, TCombine>
    | ExplicitOperator<TNativeKind, TCombine>
    | TernaryOperator<TNativeKind, TCombine>
    | DelimitedOperator<TNativeKind, TCombine>
    | PrefixOperator<TNativeKind, TCombine>
    | SuffixOperator<TNativeKind, TCombine>
    | InfixOperator<TNativeKind, TCombine>;
// {
//     operator: string,
//     replace?(context: TypeInferenceContext<Type<TNativeKind>>, ...args: ExpressionLite[]): ExpressionLite,
//     commutative: boolean,
//     associative: boolean,
//     distributive: boolean,
//     transitive?: boolean
//     type: 'prefix' | 'infix' | 'suffix' | 'implicit' | 'explicit'
//     precedence: number,
//     associativity: Associativity,
//     parsingModes: string[]
// } & FunctionType<TNativeKind>;

export interface ParamDescriptor<TNative>
{
    name: VariableDeclarationTarget<TNative>;
    type: Type<TNative>;
    optional?: boolean | undefined;
    rest?: boolean | undefined;
    parsingMode?: string;
    tokenType?: TokenTypes;
}

// ─── Class types ───────────────────────────────────────────────────
export interface ClassType<TNative>
    extends Partial<GenericType<TNative>>
{
    kind: "class";
    name: string;
    superClass: ClassType<TNative> | TypeReference<TNative> | undefined;
    interfaces: Type<TNative>[];
    instanceType: ObjectType<TNative>;   // the shape of `new C()`
    staticType: ObjectType<TNative>;     // the shape of `C` itself
    constructors: FunctionType<TNative>[];
    /** the `length` of the class as a function: what its declared constructor takes */
    constructorLength?: number; constructorRest?: boolean; constructorParameters?: readonly { rest?: boolean | undefined }[];
    /** a specialization (`Array<number>`): the type arguments it was made with, in the order of the declaration's type parameters */
    appliedTypeArgs?: Type<TNative>[];
    /** a specialization: the generic declaration it was made from (so free parameters in `appliedTypeArgs` can be bound later) */
    genericOrigin?: ClassType<TNative>;
    /** a clone of a generic native class (`Set$number`): the template it was cloned from (`appliedTypeArgs` has the arguments) */
    templateName?: string;
    /** a clone of a generic native class: the type arguments it was cloned for (not `appliedTypeArgs`: the class is not a specialization) */
    cloneTypeArgs?: Type<TNative>[];
    /** names of the instance methods this class declares itself (not inherited) */
    ownMethods?: Set<string>;
    /** names of the static fields: read from their storage, even when they hold a function (unlike a static method) */
    staticFields?: Set<string>;
    /** the static members this class declares itself: an inherited one is the base's */
    ownStatics?: Set<string>;
    /** names of the members this class declares `private` (fields, methods, accessors, constructor parameter properties, static ones too): only the class itself uses them */
    privateMembers?: Set<string>;
    /** names of the members this class declares `protected`: only the class and the classes derived from it use them */
    protectedMembers?: Set<string>;
    /**
     * Virtual dispatch table layout (method names, base slots first). Present on every class of an
     * inheritance hierarchy; instances then carry the table pointer in their first field (`__vtable`).
     */
    virtualSlots?: string[];
    /** `get x()` / `set x(v)` members: compiled as methods `__get_x` / `__set_x`, member access calls them */
    accessors?: Map<string, { get: boolean; set: boolean; static: boolean }>;
    /**
     * `true`: a `native class` (fixed struct layout). `false`: a plain class, i.e. an ECMAScript object
     * (`JSObject` with a prototype chain). Undefined for built-in classes without a declaration.
     */
    native?: boolean;
    /** a value type (`struct`): held by value, copied on assignment and when passed or returned */
    valueType?: boolean;
    owned?: boolean;
    /** set on the type of the class itself used as a value (`typeof Foo`), naming the class: without it the type is an instance of the class */
    classValue?: ClassType<TNative>;
    /** declared in a function whose variables it uses: the class is a value made by each evaluation, not a symbol of the program */
    capturing?: boolean;
}

const classValues = new WeakMap<object, unknown>();

/** the type of the plain class `cls` itself, as a value: a function whose properties are the statics (`typeof Foo`) */
export function classValueOf<TNative>(cls: ClassType<TNative>): ClassType<TNative>
{
    if (cls.classValue)
        return cls;
    let value = classValues.get(cls) as ClassType<TNative> | undefined;
    if (!value)
        classValues.set(cls, value = { ...cls, classValue: cls });
    return value;
}

/** the class itself (`typeof A`, a constant naming it): its members are the statics */
export function isClassValue(type: { kind: string; classValue?: unknown }): boolean
{
    return type.kind === 'class' && !!type.classValue;
}

/** the type of an instance, given the type of a class value or of an instance */
export function instanceOfClassValue<T>(type: T): T
{
    return (type as { classValue?: T } | undefined)?.classValue ?? type;
}

export const ArrayClassType = {
    kind: 'class',
    name: 'Array',
    typeParams: [{ kind: 'typeParam', name: 'T' }],
    superClass: undefined,
    interfaces: [],
    constructors: [] as FunctionType<any>[],
    instanceType: {
        kind: 'object',
        callSignatures: [],
        indexSignature: {
            keyType: numberType,
            valueType: { kind: 'typeParam', name: 'T' },
        },
        properties: new Map<string, PropertyDescriptor<any>>([
            ['length', { type: numberType, optional: false, readonly: false }],
        ])
    },
    staticType: {
        kind: 'object',
        properties: new Map<PropertyKey, any>(),
        callSignatures: [],
        indexSignature: undefined
    }
} satisfies ClassType<LLVMIRType>;
// `Array.isArray(x)`: answered from the static type, or from the tag of a boxed `any`
ArrayClassType.staticType.properties.set('isArray', {
    optional: false,
    readonly: true,
    // (used as a value, it is this runtime function; `arrayGuard`: what it accepts is an array)
    type: { kind: 'function', parameters: [{ name: 'value', optional: false, rest: false, type: anyType }], returnType: booleanType, implementation: 'ECMAScriptArray.isArray', arrayGuard: true } as FunctionType<any>,
});
ArrayClassType.constructors.push({
    kind: 'function',
    parameters: [{ name: 'length', optional: true, rest: false, type: numberType }],
    returnType: ArrayClassType
})

ArrayClassType.instanceType.properties.set('slice', {
    optional: false,
    readonly: false,
    type: {
        kind: 'function',
        parameters: [
            {
                name: 'start',
                optional: true,
                rest: false,
                type: numberType
            }, {
                name: 'end',
                optional: true,
                rest: false,
                type: numberType
            },
        ],
        returnType: { kind: 'typeRef', name: 'Array<T>', base: ArrayClassType, typeArgs: [{ kind: 'typeParam', name: 'T' }] }
    }
})

ArrayClassType.instanceType.properties.set('concat', {
    optional: false,
    readonly: false,
    type: {
        kind: 'function',
        parameters: [
            {
                name: 'others',
                optional: false,
                rest: true,
                type: { kind: 'typeRef', name: '', base: ArrayClassType, typeArgs: [{ kind: 'typeParam', name: 'T' }] }
            }
        ],
        returnType: { kind: 'typeRef', name: '', base: ArrayClassType, typeArgs: [{ kind: 'typeParam', name: 'T' }] }
    }
})
// Callback based methods (typing only: the code is in the array class, ecmascript-array.tsn)
{
    const T: Type<any> = { kind: 'typeParam', name: 'T' };
    const U: Type<any> = { kind: 'typeParam', name: 'U' };
    // no `base`: the class is looked up by name when the member is used, after a method-level type parameter (`U`) is bound
    const arrayOf = (item: Type<any>): Type<any> => ({ kind: 'typeRef', name: 'Array', typeArgs: [item] });
    const callback = (returnType: Type<any>, ...parameters: Type<any>[]): Type<any> => ({
        kind: 'function',
        parameters: parameters.map((type, i) => ({ name: ['value', 'index', 'array'][i]!, optional: false, rest: false, type })),
        returnType,
    });
    const method = (name: string, parameters: { name: string; type: Type<any> }[], returnType: Type<any>, typeParams: Type<any>[] = []): void =>
    {
        ArrayClassType.instanceType.properties.set(name, {
            optional: false, readonly: false,
            type: { kind: 'function', parameters: parameters.map(parameter => ({ ...parameter, optional: false, rest: false })), returnType, typeParams: typeParams as any },
        });
    };
    method('forEach', [{ name: 'callback', type: callback(voidType, T, numberType) }], voidType);
    method('map', [{ name: 'callback', type: callback(U, T, numberType) }], arrayOf(U), [{ kind: 'typeParam', name: 'U' }]);
    method('flatMap', [{ name: 'callback', type: callback(arrayOf(U), T, numberType) }], arrayOf(U), [{ kind: 'typeParam', name: 'U' }]);
    method('filter', [{ name: 'callback', type: callback(booleanType, T, numberType) }], arrayOf(T));
    method('some', [{ name: 'callback', type: callback(booleanType, T, numberType) }], booleanType);
    method('every', [{ name: 'callback', type: callback(booleanType, T, numberType) }], booleanType);
    method('findIndex', [{ name: 'callback', type: callback(booleanType, T, numberType) }], numberType);
    method('find', [{ name: 'callback', type: callback(booleanType, T, numberType) }], { kind: 'union', members: [T, undefinedType] } as any);
    method('sort', [{ name: 'compare', type: callback(numberType, T, T) }], arrayOf(T));
    // `[index, value]` pairs: each a tuple (an array of slots), built by the runtime's `entries()` / `values()`
    method('entries', [], arrayOf({ kind: 'tuple', elements: [{ type: numberType }, { type: T }] } as any));
    method('values', [], arrayOf(T));
    // `[Symbol.iterator]()`: the array itself
    method('__iterator', [], arrayOf(T));
    method('reduce', [{ name: 'callback', type: callback(U, U, T, numberType) }, { name: 'initial', type: U }], U, [{ kind: 'typeParam', name: 'U' }]);
}
// (an empty array has nothing to give)
for (const name of ['pop', 'shift'])
    ArrayClassType.instanceType.properties.set(name, {
        optional: false, readonly: false, type: {
            kind: 'function',
            parameters: [],
            returnType: { kind: 'union', members: [{ kind: 'typeParam', name: 'T' }, { kind: 'primitive', name: 'undefined', tokenType: 'constant' }] },
        }
    })
ArrayClassType.instanceType.properties.set('push', {
    optional: false, readonly: false, type: {
        kind: 'function',
        parameters: [{
            name: 'items',
            rest: true,
            optional: false,
            type: { kind: 'typeParam', name: 'T' },
        }],
        returnType: numberType
    }
})

/**
 * `RawPointer<T>`: a native pointer to elements of type `T`, indexed by the width of `T` (it lowers to `T*`). The block it points at has
 * no header and no length; it is what `TypedArray<T>` is built over (JSVALUE_REFACTOR_PLAN.md, the array class).
 */
export const PointerClassType = {
    kind: 'class',
    name: 'RawPointer',
    // (a native class indexed by number: its indexes follow the native array rules)
    native: true,
    typeParams: [{ kind: 'typeParam', name: 'T' }],
    superClass: undefined,
    interfaces: [],
    constructors: [] as FunctionType<any>[],
    instanceType: {
        kind: 'object',
        callSignatures: [],
        indexSignature: { keyType: numberType, valueType: { kind: 'typeParam', name: 'T' } },
        properties: new Map<string, PropertyDescriptor<any>>(['stride', 'elementFormat'].map(name => [name, { type: { kind: 'native', native: { kind: 'u32' } } as Type<any>, optional: false, readonly: true }]))
    },
    staticType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [], indexSignature: undefined }
} satisfies ClassType<LLVMIRType>;

export const TypedArrayClassType = {
    kind: 'class',
    constructors: [...ArrayClassType.constructors],
    superClass: { kind: 'typeRef', name: 'Array', base: ArrayClassType, typeArgs: [{ kind: 'typeParam', name: 'T' }] },
    instanceType: {
        properties: new Map<PropertyKey, any>(),
        callSignatures: [],
        indexSignature: undefined,
        kind: 'object',
    },
    interfaces: [],
    name: 'TypedArray<T>',
    staticType: ArrayClassType.staticType,
    typeParams: ArrayClassType.typeParams
} satisfies ClassType<PrimitiveKind>;

TypedArrayClassType.instanceType.properties.set('subarray', {
    optional: false,
    readonly: false,
    type: {
        kind: 'function',
        parameters: [
            {
                name: 'start',
                optional: true,
                rest: false,
                type: numberType
            }, {
                name: 'end',
                optional: true,
                rest: false,
                type: numberType
            },
        ],
        returnType: { kind: 'typeRef', base: TypedArrayClassType, typeArgs: [{ kind: 'typeParam', name: 'T' }] }
    }
})


export const StringClassType = {
    kind: "class",
    name: "String",
    superClass: undefined,
    interfaces: [stringType],
    instanceType: {
        kind: "object",
        properties: new Map(
            [
                ["length" as const, { type: numberType, optional: false, readonly: true }],
                ["toString" as const, { type: { kind: "function", parameters: [], returnType: stringType }, optional: false, readonly: true }],
                ...Object.entries({
                    slice: [[numberType, true], [numberType, true]],
                    substring: [[numberType, false], [numberType, true]],
                    indexOf: [[stringType, false], [numberType, true]],
                    lastIndexOf: [[stringType, false]],
                    startsWith: [[stringType, false], [numberType, true]],
                    endsWith: [[stringType, false]],
                    includes: [[stringType, false]],
                    charAt: [[numberType, false]],
                    charCodeAt: [[numberType, false]],
                    codePointAt: [[numberType, false]],
                    trim: [],
                    toLowerCase: [],
                    toUpperCase: [],
                    padStart: [[numberType, false], [stringType, true]],
                    padEnd: [[numberType, false], [stringType, true]],
                    repeat: [[numberType, false]],
                    split: [[stringType, false]],
                    replace: [[stringType, false], [stringType, false]],
                    replaceAll: [[stringType, false], [stringType, false]],
                    at: [[numberType, false]],
                    trimStart: [],
                    trimEnd: [],
                } as Record<string, [Type<PrimitiveKind>, boolean][]>).map(([name, params]) => [name, {
                    type: {
                        kind: "function" as const,
                        parameters: params.map(([type, optional], index) => ({ name: `arg${index}`, type, optional, rest: false })),
                        returnType: name === 'split' ? { kind: 'typeRef' as const, name: 'string[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [stringType] }
                            : ['indexOf', 'lastIndexOf', 'charCodeAt', 'codePointAt'].includes(name) ? numberType
                                : ['startsWith', 'endsWith', 'includes'].includes(name) ? booleanType
                                    : stringType
                    } as Type<PrimitiveKind>,
                    optional: false,
                    readonly: true
                }] as const)
            ]
        ),
        callSignatures: [],
        indexSignature: undefined
    },
    staticType: {
        kind: "object",
        properties: new Map(
            [["concat" as const, { type: { kind: "function", parameters: [{ name: "str1", type: stringType, optional: false, rest: false }, { name: "str2", type: stringType, optional: false, rest: false }], returnType: stringType }, optional: false, readonly: true }]]
        ),
        callSignatures: [],
        indexSignature: undefined
    },
    constructors: []
} satisfies ClassType<PrimitiveKind>;

StringClassType.instanceType.properties.set('concat', {
    optional: false,
    readonly: true,
    type: {
        kind: 'function',
        parameters: [{ name: 'others', optional: false, rest: true, type: { kind: 'typeRef', name: 'string[]', base: ArrayClassType, typeArgs: [stringType] } }],
        returnType: stringType
    }
});

// ─── Generic / parameterized ──────────────────────────────────────
export interface TypeParam<NativeKind>
{
    kind: 'typeParam';
    name: string;
    constraint?: Type<NativeKind>;
    default?: Type<NativeKind>;
}

export interface ConditionalType<NativeKind>
{
    kind: "conditional";
    checkType: Type<NativeKind>;    // usually a bare TypeParamRef, e.g. { kind: 'typeParam', name: 'T' }
    extendsType: Type<NativeKind>;
    trueType: Type<NativeKind>;
    falseType: Type<NativeKind>;
}

export interface NarrowType<NativeKind>
{
    kind: "narrow";
    of: Type<NativeKind>;
    facts: NarrowingFact<NativeKind>[];
}

// export interface TypeParamRef<NativeKind>
// {           // reference to a type param in scope
//     kind: "typeParam";
//     name: string;
//     constraint?: Type<NativeKind>;
// }

// e.g. Array<T>, Map<K,V>
export interface GenericType<NativeKind>
{
    typeParams: TypeParam<NativeKind>[];
}
export interface GenericDeclarationType<NativeKind> extends GenericType<NativeKind>
{
    kind: "generic";
    name: string;
    base?: Type<NativeKind> | undefined;
}

// ─── Unions & intersections ───────────────────────────────────────
export interface UnionType<NativeKind> { kind: "union"; members: Type<NativeKind>[] }
export interface IntersectionType<NativeKind> { kind: "intersection"; members: Type<NativeKind>[] }

// ─── Tuple ────────────────────────────────────────────────────────
export interface TupleType<NativeKind>
{
    kind: "tuple";
    elements: { type: Type<NativeKind>; optional?: boolean | undefined; rest?: boolean | undefined }[];
}

// ─── Enum ─────────────────────────────────────────────────────────
export interface EnumType
{
    kind: "enum";
    name: string;
    members: Map<string, number | string>;
    /** `enum Key: u8`: the native type its values are stored as */
    underlying?: string | undefined;
}

// ─── Reference (unresolved yet) ───────────────────────────────────
export interface TypeReference<NativeKind>
{
    kind: "typeRef";
    name?: string;                 // e.g. "MyClass"
    base?: Type<NativeKind> | undefined;
    typeArgs?: Type<NativeKind>[] | undefined;
    modulePath?: string;          // filled in by import resolution
    /** `u8[33]`: a length, accepted only on an `inline` property of a native class (the array is stored in the struct) */
    fixedLength?: number | undefined;
}

// ─── infer binder (inside a conditional's extendsType) ────────────
export interface InferType
{
    kind: "infer";
    name: string;
}

// ─── type predicate (custom type guard: `function isFoo(x): x is Foo`) ────
export interface PredicateType<NativeKind>
{
    kind: "predicate";
    paramName: string;       // which parameter this narrows, e.g. "value" in `value is Foo`
    type: Type<NativeKind>;  // the narrowed type when the predicate returns true
}
// ─── The master union ─────────────────────────────────────────────
export type Type<NativeKind> =
    | PrimitiveType
    | LiteralType<NativeKind>
    | NativeType<NativeKind>
    | ObjectType<NativeKind>
    | FunctionType<NativeKind>
    | ClassType<NativeKind>
    | TypeParam<NativeKind>
    | GenericDeclarationType<NativeKind>
    | UnionType<NativeKind>
    | IntersectionType<NativeKind>
    | TupleType<NativeKind>
    | EnumType
    | TypeReference<NativeKind>
    | ConditionalType<NativeKind>
    | InferType
    | NarrowType<NativeKind>
    | PredicateType<NativeKind>
    ;

export const u8 = { kind: 'native', native: u8Type } satisfies NativeType<LLVMIRType>;
export const ptr = { kind: 'native', native: { kind: 'ptr', to: { kind: 'i8' } } } satisfies NativeType<LLVMIRType>;
/** runtime code writes `JSValue` where it holds an ECMAScript value and `ptr` where it holds an address (DYNAMIC_CALL_PLAN.md) */
export const JSValue = { kind: 'native', native: jsValueType } satisfies NativeType<LLVMIRType>;
export const u32 = { kind: 'native', native: u32Type } satisfies NativeType<LLVMIRType>;
export const i32 = { kind: 'native', native: i32Type } satisfies NativeType<LLVMIRType>;

// the other integer and float widths of C
export const i16 = { kind: 'native', native: i16Type } satisfies NativeType<LLVMIRType>;
export const u16 = { kind: 'native', native: u16Type } satisfies NativeType<LLVMIRType>;
export const i64 = { kind: 'native', native: i64Type } satisfies NativeType<LLVMIRType>;
export const u64 = { kind: 'native', native: u64Type } satisfies NativeType<LLVMIRType>;
export const f32 = { kind: 'native', native: f32Type } satisfies NativeType<LLVMIRType>;
export const f64 = { kind: 'native', native: f64Type } satisfies NativeType<LLVMIRType>;
/** the address of NUL-terminated bytes, as C takes text */
export const cstring = { kind: 'native', native: { kind: 'cstring' } } satisfies NativeType<LLVMIRType>;

export const MandatoryType ={ kind: 'typeRef', name: '##Mandatory' } satisfies Type<any>;

const typeParamRef = (name: string): Type<PrimitiveKind> => ({ kind: 'typeParam', name });
const selfRef = (name: string, base: ClassType<PrimitiveKind>, params: string[]): Type<PrimitiveKind> =>
    ({ kind: 'typeRef', name: `${name}<${params.join(', ')}>`, base, typeArgs: params.map(typeParamRef) });
const method = (parameters: [string, Type<PrimitiveKind>][], returnType: Type<PrimitiveKind>): PropertyDescriptor<PrimitiveKind> => ({
    optional: false,
    readonly: true,
    type: { kind: 'function', parameters: parameters.map(([name, type]) => ({ name, type, optional: false, rest: false })), returnType },
});
const arrayOf = (element: Type<PrimitiveKind>): Type<PrimitiveKind> =>
    ({ kind: 'typeRef', name: 'Array', typeArgs: [element] });

/**
 * `Map<K, V>` / `Set<T>`. Backed by the type-erased runtime in `collections.tsn`; the constructor takes
 * a hidden `kind` argument (1 = string keys) that the compiler fills in from the key type.
 */
function parameterOf(name: string, type: any)
{
    return { name, optional: false, rest: false, type };
}

/** what `values()` / `keys()` / `entries()` hand out: typing surface of the runtime class in collections.tsn (like `Map`) */
export const CollectionIteratorClassType: ClassType<PrimitiveKind> = {
    kind: 'class',
    name: 'CollectionIterator',
    native: true,
    typeParams: [{ kind: 'typeParam', name: 'T' }],
    superClass: undefined,
    interfaces: [],
    constructors: [],
    instanceType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
    staticType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
};
const iteratorOf = (element: Type<PrimitiveKind>): Type<PrimitiveKind> => ({ kind: 'typeRef', name: 'CollectionIterator', base: CollectionIteratorClassType, typeArgs: [element] });
{
    const element = typeParamRef('T');
    const visitor = (returnType: Type<PrimitiveKind>): Type<PrimitiveKind> => ({ kind: 'function', parameters: [parameterOf('value', element), parameterOf('index', numberType)], returnType });
    const orAbsent: Type<PrimitiveKind> = { kind: 'union', members: [element, undefinedType] };
    const mapped = method([['fn', visitor(typeParamRef('U'))]], iteratorOf(typeParamRef('U')));
    (mapped.type as FunctionType<PrimitiveKind>).typeParams = [{ kind: 'typeParam', name: 'U' }];
    for (const [name, descriptor] of Object.entries({
        next: method([], { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>([['done', { type: booleanType, optional: false, readonly: true }], ['value', { type: orAbsent, optional: false, readonly: true }]]) }),
        toArray: method([], arrayOf(element)),
        map: mapped,
        filter: method([['fn', visitor(booleanType)]], iteratorOf(element)),
        some: method([['fn', visitor(booleanType)]], booleanType),
        every: method([['fn', visitor(booleanType)]], booleanType),
        find: method([['fn', visitor(booleanType)]], orAbsent),
        forEach: method([['fn', visitor(voidType)]], voidType),
    }))
        (CollectionIteratorClassType.instanceType as ObjectType<PrimitiveKind>).properties.set(name, descriptor);
    (CollectionIteratorClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('__iterator', method([], arrayOf(element))); // (set apart like Map's)
}

export const MapClassType: ClassType<PrimitiveKind> = {
    kind: 'class',
    name: 'Map',
    typeParams: [{ kind: 'typeParam', name: 'K' }, { kind: 'typeParam', name: 'V' }],
    superClass: undefined,
    interfaces: [],
    constructors: [],
    instanceType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
    staticType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
};
// `new Map(entries)`: an optional array of `[key, value]` pairs (the compiler adds the hidden `kind` after it)
MapClassType.constructors.push({ kind: 'function', parameters: [{ name: 'entries', optional: true, rest: false, type: arrayOf({ kind: 'tuple', elements: [{ type: typeParamRef('K') }, { type: typeParamRef('V') }] }) }], returnType: selfRef('Map', MapClassType, ['K', 'V']) });
(MapClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('size', { type: numberType, optional: false, readonly: true });
for (const [name, descriptor] of Object.entries({
    get: method([['key', typeParamRef('K')]], { kind: 'union', members: [typeParamRef('V'), undefinedType] }),
    set: method([['key', typeParamRef('K')], ['value', typeParamRef('V')]], selfRef('Map', MapClassType, ['K', 'V'])),
    has: method([['key', typeParamRef('K')]], booleanType),
    delete: method([['key', typeParamRef('K')]], booleanType),
    clear: method([], voidType),
    forEach: method([['callback', { kind: 'function', parameters: [parameterOf('value', typeParamRef('V')), parameterOf('key', typeParamRef('K')), parameterOf('map', selfRef('Map', MapClassType, ['K', 'V']))], returnType: voidType }]], voidType),
    keys: method([], iteratorOf(typeParamRef('K'))),
    values: method([], iteratorOf(typeParamRef('V'))),
    entries: method([], iteratorOf({ kind: 'tuple', elements: [{ type: typeParamRef('K') }, { type: typeParamRef('V') }] })),
}))
    (MapClassType.instanceType as ObjectType<PrimitiveKind>).properties.set(name, descriptor);
// `[Symbol.iterator]()`: what `for..of` walks (collections.tsn hands out its entries)
// (set apart: `Object.entries` does not list a name starting with `__`, which the runtime keeps for itself)
(MapClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('__iterator', method([], arrayOf({ kind: 'tuple', elements: [{ type: typeParamRef('K') }, { type: typeParamRef('V') }] })));

/**
 * The standard `Error`, a plain (prototype based) class implemented by `ecmascript-base/error.tsn`.
 * Declared here so programs can use it before the runtime module is pulled in (`throw new Error("x")`).
 */
export const ErrorClassType: ClassType<PrimitiveKind> = {
    kind: 'class',
    name: 'Error',
    native: false,
    ownMethods: new Set(['toString']),
    typeParams: [],
    superClass: undefined,
    interfaces: [],
    constructors: [],
    instanceType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
    staticType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
};
ErrorClassType.constructors.push({ kind: 'function', parameters: [{ name: 'message', optional: true, rest: false, type: stringType }, { name: 'options', optional: true, rest: false, type: anyType }], returnType: ErrorClassType });
(ErrorClassType.staticType as ObjectType<PrimitiveKind>).properties.set('captureStackTrace', { type: { kind: 'function', parameters: [{ name: 'target', optional: false, rest: false, type: anyType }], returnType: voidType }, optional: false, readonly: false });
(ErrorClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('message', { type: stringType, optional: false, readonly: false });
// (natively there are no stack traces: an error has none unless the program sets one)
(ErrorClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('stack', { type: { kind: 'union', members: [stringType, undefinedType] }, optional: true, readonly: false });
(ErrorClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('cause', { type: anyType, optional: true, readonly: false });
(ErrorClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('toString', { type: { kind: 'function', parameters: [], returnType: stringType }, optional: false, readonly: false });

export const SetClassType: ClassType<PrimitiveKind> = {
    kind: 'class',
    name: 'Set',
    typeParams: [{ kind: 'typeParam', name: 'T' }],
    superClass: undefined,
    interfaces: [],
    constructors: [],
    instanceType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
    staticType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
};
// `new Set(values)`: an optional array of values (the compiler adds the hidden `kind` after it)
SetClassType.constructors.push({ kind: 'function', parameters: [{ name: 'values', optional: true, rest: false, type: arrayOf(typeParamRef('T')) }], returnType: selfRef('Set', SetClassType, ['T']) });
(SetClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('size', { type: numberType, optional: false, readonly: true });
for (const [name, descriptor] of Object.entries({
    add: method([['value', typeParamRef('T')]], selfRef('Set', SetClassType, ['T'])),
    has: method([['value', typeParamRef('T')]], booleanType),
    delete: method([['value', typeParamRef('T')]], booleanType),
    clear: method([], voidType),
    values: method([], iteratorOf(typeParamRef('T'))),
    keys: method([], iteratorOf(typeParamRef('T'))),
    forEach: method([['callback', { kind: 'function', parameters: [parameterOf('value', typeParamRef('T')), parameterOf('again', typeParamRef('T')), parameterOf('set', selfRef('Set', SetClassType, ['T']))], returnType: voidType }]], voidType),
    union: method([['other', selfRef('Set', SetClassType, ['T'])]], selfRef('Set', SetClassType, ['T'])),
}))
    (SetClassType.instanceType as ObjectType<PrimitiveKind>).properties.set(name, descriptor);
// `[Symbol.iterator]()`: what `for..of` walks (collections.tsn hands out its values; set apart like Map's)
(SetClassType.instanceType as ObjectType<PrimitiveKind>).properties.set('__iterator', method([], arrayOf(typeParamRef('T'))));

/** `RegExpExecArray`, what `exec` returns (regexp.tsn): the groups plus the offset of the match */
const regExpExecArrayType: Type<PrimitiveKind> = { kind: 'intersection', members: [{ kind: 'typeRef', name: 'string[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [stringType] }, { kind: 'object', properties: new Map([['index', { type: numberType, optional: false, readonly: false }]]), callSignatures: [], indexSignature: undefined }] };
/** `RegExp`: typing surface of the runtime class in `ecmascript-base/regexp.tsn` (like `Map`). */
export const RegExpClassType: ClassType<PrimitiveKind> = {
    kind: 'class',
    name: 'RegExp',
    native: true,
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [], indexSignature: undefined },
    staticType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [], indexSignature: undefined },
    constructors: [],
};
RegExpClassType.constructors.push({
    kind: 'function',
    parameters: [{ name: 'source', optional: false, rest: false, type: stringType }, { name: 'flags', optional: true, rest: false, type: stringType }],
    returnType: { kind: 'typeRef', name: 'RegExp', base: RegExpClassType },
});
{
    const props = (RegExpClassType.instanceType as ObjectType<PrimitiveKind>).properties;
    const matchArray: Type<PrimitiveKind> = { kind: 'union', members: [{ kind: 'typeRef', name: 'string[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [stringType] }, undefinedType] };
    props.set('test', method([['input', stringType]], booleanType));
    props.set('exec', method([['input', stringType]], { kind: 'union', members: [regExpExecArrayType, undefinedType] }));
    const stringArrays: Type<PrimitiveKind> = { kind: 'typeRef', name: 'string[][]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [{ kind: 'typeRef', name: 'string[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [stringType] }] };
    props.set('matchAll', method([['input', stringType]], stringArrays));
    props.set('match', method([['input', stringType]], matchArray));
    props.set('search', method([['input', stringType]], numberType));
    props.set('replace', method([['input', stringType], ['replacement', stringType]], stringType));
    props.set('split', method([['input', stringType]], { kind: 'typeRef', name: 'string[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [stringType] }));
    for (const name of ['lastIndex', 'matchIndex'])
        props.set(name, { type: numberType, optional: false, readonly: false });
    for (const name of ['global', 'sticky', 'ignoreCase', 'multiline'])
        props.set(name, { type: booleanType, optional: false, readonly: true });
    for (const name of ['source', 'flags'])
        props.set(name, { type: stringType, optional: false, readonly: true });
}

const stringArrayType: Type<PrimitiveKind> = { kind: 'typeRef', name: 'string[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [stringType] };
const unknownArrayType: Type<PrimitiveKind> = { kind: 'typeRef', name: 'unknown[]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [unknownType] };
const objectFunction = (returnType: Type<PrimitiveKind>, implementation?: string): PropertyDescriptor<PrimitiveKind> => ({
    // (`implementation`: the runtime function the method is when used as a value)
    type: { kind: 'function', parameters: [{ name: 'o', type: anyType, optional: false, rest: false }], returnType, implementation } as FunctionType<PrimitiveKind>,
    optional: false,
    readonly: true
});

/** `Object.freeze(o)` and the others that hand back the object they were given: `(o: T, ...rest) => T` */
const sameObjectFunction = (...rest: { name: string; type: Type<PrimitiveKind>; membersThis?: Type<PrimitiveKind> }[]): PropertyDescriptor<PrimitiveKind> => ({
    type: {
        kind: 'function',
        parameters: [{ name: 'o', type: { kind: 'typeParam', name: 'T' }, optional: false, rest: false }, ...rest.map(parameter => ({ ...parameter, optional: false, rest: false }))],
        returnType: { kind: 'typeParam', name: 'T' },
        typeParams: [{ kind: 'typeParam', name: 'T' }],
    } as unknown as FunctionType<PrimitiveKind>,
    optional: false,
    readonly: true,
});

/** Minimal `Object` global: enough surface for type inference; runtime support is future work. */
export const ObjectGlobalType: ObjectType<PrimitiveKind> = {
    kind: 'object',
    properties: new Map([
        ['keys', objectFunction(stringArrayType, 'ObjectRuntime.keysOf')],
        ['values', objectFunction(unknownArrayType, 'ObjectRuntime.valuesOf')],
        ['assign', {
            type: {
                kind: 'function',
                parameters: [
                    { name: 'target', type: { kind: 'typeParam', name: 'T' }, optional: false, rest: false },
                    { name: 'source', type: { kind: 'typeParam', name: 'U' }, optional: false, rest: false },
                    { name: 'others', type: anyType, optional: true, rest: true },
                ],
                returnType: { kind: 'intersection', members: [{ kind: 'typeParam', name: 'T' }, { kind: 'typeParam', name: 'U' }] } as any,
                typeParams: [{ kind: 'typeParam', name: 'T' }, { kind: 'typeParam', name: 'U' }] as any,
            },
            optional: false,
            readonly: true,
        }],
        ['is', {
            type: { kind: 'function', parameters: [{ name: 'a', type: anyType, optional: false, rest: false }, { name: 'b', type: anyType, optional: false, rest: false }], returnType: booleanType } as FunctionType<PrimitiveKind>,
            optional: false,
            readonly: true,
        }],
        ['getOwnPropertyNames', objectFunction(stringArrayType)],
        ['defineProperty', sameObjectFunction({ name: 'key', type: anyType }, { name: 'attributes', type: anyType, membersThis: anyType })],
        ['getOwnPropertyDescriptor', {
            type: { kind: 'function', parameters: [{ name: 'o', type: anyType, optional: false, rest: false }, { name: 'key', type: anyType, optional: false, rest: false }], returnType: anyType } as FunctionType<PrimitiveKind>,
            optional: false,
            readonly: true,
        }],
        ['freeze', sameObjectFunction()],
        ['seal', sameObjectFunction()],
        ['preventExtensions', sameObjectFunction()],
        ['isFrozen', objectFunction(booleanType)],
        ['isSealed', objectFunction(booleanType)],
        ['isExtensible', objectFunction(booleanType)],
        ['create', objectFunction(anyType)],
        ['getPrototypeOf', objectFunction(anyType)],
        ['entries', objectFunction({ kind: 'typeRef', name: 'unknown[][]', base: ArrayClassType as Type<PrimitiveKind>, typeArgs: [unknownArrayType] }, 'ObjectRuntime.entriesOf')],
    ]),
    callSignatures: [],
    indexSignature: undefined
};

/** `String` global: only the static factories; runtime is `NumberRuntime` (swapped in by llvm-string-usage). */
export const StringGlobalType: ObjectType<PrimitiveKind> = {
    kind: 'object',
    properties: new Map(['fromCharCode', 'fromCodePoint'].map(name => [name, {
        type: { kind: 'function', parameters: [{ name: 'code', type: numberType, optional: false, rest: false }], returnType: stringType, implementation: `ECMAScriptString.${name}` } as FunctionType<PrimitiveKind>,
        optional: false,
        readonly: true,
    }] as const)),
    callSignatures: [{ kind: 'function', parameters: [{ name: 'value', type: anyType, optional: false, rest: false }], returnType: stringType }] as any,
    indexSignature: undefined
};

export const parseIntType: Type<PrimitiveKind> = {
    kind: 'function',
    parameters: [
        { name: 'text', type: stringType, optional: false, rest: false },
        { name: 'radix', type: numberType, optional: true, rest: false },
    ],
    returnType: numberType,
};

/** the type of a built-in that has none as a name (`Array`), until what expects it says `any`: kept as it is, it is an error at emit */
export const builtinValueType: Type<any> = { ...unknownType };

const parseTextType: Type<PrimitiveKind> = {
    kind: 'function',
    parameters: [{ name: 'text', type: stringType, optional: false, rest: false }],
    returnType: numberType,
};

/** a built-in type by name; `usize` is as wide as a pointer of the target (`pointerBytes`: 4 for `--arch wasm32`) */
export function builtInType(name: string, pointerBytes: number | undefined): unknown
{
    if (name === 'usize' && pointerBytes === 4)
        return u32;
    return (BuiltInTypes as Record<string, unknown>)[name];
}

export const BuiltInTypes = {
    void: voidType,
    never: neverType,
    string: StringClassType,
    array: ArrayClassType,
    typedArray: TypedArrayClassType,
    unknown: unknownType,
    boolean: booleanType,
    number: numberType,
    any: anyType,
    undefined: undefinedType,
    null: nullType,
    u32: u32,
    i32: i32,
    u8: u8,
    i16: i16,
    u16: u16,
    i64: i64,
    u64: u64,
    // `size_t`: 64 bits here; the type plugins read it as `u32` for a 32 bit target (`--arch wasm32`)
    usize: u64,
    f32: f32,
    f64: f64,
    cstring: cstring,
    ptr: ptr,
    JSValue: JSValue,
    // TypeScript's `string | number | symbol` (symbol keys are not told apart here): unknown, it was lowered as a plain
    // object and `typeof key === 'string'` was false for every key
    PropertyKey: { kind: 'union', members: [StringClassType, numberType] },
    Exclude: {
        kind: 'generic',
        name: 'Exclude',
        base: {
            kind: 'conditional',
            checkType: { kind: 'typeRef', name: 'TIn' },
            extendsType: { kind: 'union', members: [{ kind: 'typeRef', name: 'TExclude' }] },
            trueType: neverType,
            falseType: { kind: 'typeRef', name: 'TIn' }
        },
        typeParams: [{ kind: 'typeParam', name: 'TIn' }, { kind: 'typeParam', name: 'TExclude' }]
    },
    // `Record<K, V>`: an object whose every key has the value type V
    Record: {
        kind: 'generic',
        name: 'Record',
        base: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [], indexSignature: { keyType: { kind: 'typeParam', name: 'K' }, valueType: { kind: 'typeParam', name: 'V' } } },
        typeParams: [{ kind: 'typeParam', name: 'K' }, { kind: 'typeParam', name: 'V' }]
    },
    // `Iterable<T>`: what `for..of` accepts. Arrays, Sets and Maps are native, so a parameter typed so is an `Array<T>`;
    // a Set / Map / iterable object passed to it is converted at the call (see the call inference)
    Iterable: {
        kind: 'generic',
        name: 'Iterable',
        base: { kind: 'typeRef', name: 'Array', typeArgs: [{ kind: 'typeParam', name: 'T' }] },
        typeParams: [{ kind: 'typeParam', name: 'T' }]
    },
    // `Extract<T, U>`: the members of T assignable to U
    Extract: {
        kind: 'generic',
        name: 'Extract',
        base: {
            kind: 'conditional',
            checkType: { kind: 'typeRef', name: 'TIn' },
            extendsType: { kind: 'typeRef', name: 'TExtract' },
            trueType: { kind: 'typeRef', name: 'TIn' },
            falseType: neverType
        },
        typeParams: [{ kind: 'typeParam', name: 'TIn' }, { kind: 'typeParam', name: 'TExtract' }]
    },
    // `Partial<T>` / `Required<T>` / `Readonly<T>`: absence is not tracked (non-strict null) and readonly is not enforced, so they are `T`
    Partial: { kind: 'generic', name: 'Partial', base: { kind: 'typeParam', name: 'T' }, typeParams: [{ kind: 'typeParam', name: 'T' }] },
    Required: { kind: 'generic', name: 'Required', base: { kind: 'typeParam', name: 'T' }, typeParams: [{ kind: 'typeParam', name: 'T' }] },
    Readonly: { kind: 'generic', name: 'Readonly', base: { kind: 'typeParam', name: 'T' }, typeParams: [{ kind: 'typeParam', name: 'T' }] },
    // read-only views are the collection itself (readonly is not enforced)
    ReadonlyMap: MapClassType,
    ReadonlySet: SetClassType,
    ReadonlyArray: ArrayClassType,
    '##Mandatory': MandatoryType,
    RawPointer: PointerClassType,
    Error: ErrorClassType,
    RegExp: RegExpClassType,
    RegExpExecArray: regExpExecArrayType,
    Map: MapClassType,
    CollectionIterator: CollectionIteratorClassType, MapIterator: CollectionIteratorClassType, SetIterator: CollectionIteratorClassType,
    Set: SetClassType,
    Object: ObjectGlobalType,
    String: StringGlobalType,
    Boolean: { kind: 'function', parameters: [{ name: 'value', optional: false, rest: false, type: anyType }], returnType: booleanType, implementation: 'ECMAScriptBoolean.from' } as FunctionType<PrimitiveKind>,
    parseInt: parseIntType,
    parseFloat: parseTextType,
    /** what `Number(text)` on a string is rewritten into */
    tsn_toNumber: parseTextType,
    /** what `Number(value)` on anything else that is not a number is rewritten into: ToNumber at run time */
    tsn_anyToNumber: { kind: 'function', parameters: [{ name: 'value', optional: false, rest: false, type: anyType }], returnType: numberType, implementation: 'Value.toNumberValue' } as FunctionType<PrimitiveKind>,
    true: { kind: 'literal', parent: booleanType, value: true, tokenType: 'constant' },
    false: { kind: 'literal', parent: booleanType, value: false, tokenType: 'constant' },
    // (any value: converted to a number by ToNumber at run time)
    isFinite: { kind: 'function', parameters: [{ name: 'value', optional: false, rest: false, type: anyType }], returnType: booleanType, implementation: 'Value.isFiniteOf' } as FunctionType<PrimitiveKind>,
    isNaN: { kind: 'function', parameters: [{ name: 'value', optional: false, rest: false, type: anyType }], returnType: booleanType, implementation: 'Value.isNaNOf' } as FunctionType<PrimitiveKind>,
    /** `bitcast<u64>(x)`: the same bits seen as another type of the same size (`number` and `u64`, `u64` and `ptr` ...): llvm/plugins/parser/call-emit.ts */
    bitcast: {
        kind: 'function',
        parameters: [{ name: 'value', optional: false, rest: false, type: { kind: 'typeParam', name: 'U' } }],
        returnType: { kind: 'typeParam', name: 'T' },
        typeParams: [{ kind: 'typeParam', name: 'T' }, { kind: 'typeParam', name: 'U' }],
    } as unknown as FunctionType<PrimitiveKind>,
} satisfies Record<string, Type<any>>;
/**
 * A built-in class that a runtime module declares as `class name extends base {}` with the constructor of `base`: known to
 * inference before that module is pulled in (see `registerErrorClass`)
 */
export function declareBuiltInSubclass(name: string, base: string): void
{
    const known = BuiltInTypes as unknown as Record<string, Type<any>>;
    const parent = known[base] as ClassType<PrimitiveKind>;
    const copy = (type: Type<any>): ObjectType<PrimitiveKind> => ({ ...(type as ObjectType<PrimitiveKind>), properties: new Map((type as ObjectType<PrimitiveKind>).properties) });
    const declared: ClassType<PrimitiveKind> = { ...parent, name, superClass: parent, constructors: [], instanceType: copy(parent.instanceType), staticType: copy(parent.staticType) };
    declared.constructors.push({ ...parent.constructors[0]!, returnType: declared });
    known[name] = declared;
}
/** the element type of an array type: `Array<T>` as a reference, or a specialized array class (which remembers its type arguments) */
export function arrayElementOf<Kind>(type: Type<Kind> | undefined): Type<Kind> | undefined
{
    if (type?.kind === 'typeRef')
        return type.typeArgs?.[0];
    if (type?.kind === 'class')
        return type.appliedTypeArgs?.[0];
    return undefined;
}


/**
 * Whether `T[]` is a `TypedArray<T>` (fixed length, raw elements) rather than an `Array<T>`: for the native numeric types
 * (`i8`..`u64`, `f32`, `f64`). A growable array of them is asked for by name (`ECMAScriptArray<JSNative<T>>`).
 */
export function isNativeElementType(type: { kind: string; name?: string; base?: unknown; native?: { kind: string; to?: { kind: string } } } | undefined): boolean
{
    let element = type;
    if (element?.kind === 'typeRef' && !element.base && element.name !== undefined)
        element = (BuiltInTypes as unknown as Record<string, typeof element>)[element.name];
    if (element?.kind !== 'native' || !element.native)
        return false;
    const native = element.native;
    // (`ptr[]` too: a growing list of raw pointers is written `ECMAScriptArray<ptr>`)
    return ['i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'float', 'double', 'ptr'].includes(native.kind);
}

/** the type `T[]` of a native element `T`, as the type parsers write it: a `TypedArray<T>` */
export function typedArrayOf(element: Type<any>): Type<any>
{
    return { kind: 'typeRef', base: { kind: 'typeRef', name: 'TypedArray', typeArgs: [] }, typeParams: [{ kind: 'typeRef', base: element }], typeArgs: [element] } as unknown as Type<any>;
}

/** the name under which each method (static ones too) and constructor of a class sees the class it belongs to: no source name can be spelled like it */
export const enclosingClassVariable = '#class';

/**
 * an opaque handle C gives and takes (`FILE`, and `Pointer` of `std:unsafe`): a byte pointer the code can hold and pass back, but not index
 * or offset. A `Pointer` is read through a typed array view of a length the code states (`slice`).
 */
export function opaqueHandle(name: string): Type<any>
{
    return { kind: 'native', native: { kind: 'ptr', to: { kind: 'i8' } }, opaque: name } as unknown as Type<any>;
}

/** the names a class declaration makes `visibility` (`private` or `protected`): the members of `groups` (its fields, methods and accessors, static or not) and its constructor parameter properties */
export function memberNamesWithVisibility(visibility: string, groups: { name: unknown; visibility?: string }[][], parameters: { name: unknown; propertyModifiers?: { visibility?: string } }[] | undefined): Set<string>
{
    const names = new Set<string>();
    for (const group of groups)
        for (const member of group)
            if (member.visibility === visibility && typeof member.name === 'string')
                names.add(member.name as string);
    if (parameters)
        for (const parameter of parameters)
            if (parameter.propertyModifiers?.visibility === visibility && typeof parameter.name === 'string')
                names.add(parameter.name as string);
    return names;
}

/** `length` of a function: the parameters before the first that may be left out */
export function declaredLength(parameters: readonly { optional?: boolean | undefined; rest?: boolean | undefined; initializer?: unknown }[]): number
{
    const first = parameters.findIndex(parameter => parameter.optional === true || parameter.rest === true || parameter.initializer !== undefined);
    return first < 0 ? parameters.length : first;
}
