
// ============================================================================
// Type System
// ============================================================================

import type { NarrowingFact } from "../compiler/semantic/plugins/type-inference/_narrowing.js";
import type { Type } from "../compiler/semantic/plugins/type-inference/_types.js";
import type { ExpressionLite } from "./expressions/expression.js";


// ============================================================================
// Source Location
// ============================================================================

/**
 * Represents a position in source code.
 */
export interface SourcePosition
{
    line: number;
    column: number;
    offset: number;
    source?: string | undefined;
}

/**
 * Represents a span in source code.
 */
export interface SourceSpan
{
    start: SourcePosition;
    end: SourcePosition;
    source?: string;
}

/**
 * Base type for all compiler types.
 */
export interface TypeExpression<T = string> extends ExpressionLite
{
    readonly type: 'type-expression';
    readonly name: string;
    readonly internalType: T;
}

// ============================================================================
// Built-in Types
// ============================================================================

// export const BuiltinTypes = {
//     // Integers
//     i8: i8Type,
//     i16: i16Type,
//     i32: i32Type,
//     i64: i64Type,
//     i128: i128Type,

//     // Unsigned integers
//     u8: u8Type,
//     u16: u16Type,
//     u32: u32Type,
//     u64: u64Type,
//     u128: u128Type,

//     // Floats
//     f32: f32Type,
//     f64: f64Type,

//     // Other primitives
//     bool: i1Type,
//     char: u32Type,

//     // Special types
//     void: { kind: TypeKind.Void, name: 'void', internalType: 'void', toString: () => 'void' } as TypeExpression<string>,
//     never: { kind: TypeKind.Never, name: 'never', internalType: 'void', toString: () => 'never' } as TypeExpression<string>,
// } as const;


// ============================================================================
// Lifetime (Rust-like semantics)
// ============================================================================

/**
 * Represents a lifetime for ownership semantics.
 */
export interface Lifetime<Kind = string>
{
    readonly name: string;
    readonly scope: Scope<Kind>;
}

/**
 * Represents a scope for variable lifetime tracking.
 */
export interface Scope<Kind = string>
{
    readonly types: Map<string, TypeInfo<Kind>>;
    readonly variables: Map<PropertyKey, VariableInfo<Kind>>;
    facts: NarrowingFact<Kind>[]
}

export interface TypeInfo<Kind>
{
    readonly name: string;
    readonly type: Type<Kind>;
}

/**
 * Information about a variable for ownership tracking.
 */
export interface VariableInfo<TNative = string>
{
    readonly name: PropertyKey;
    type: Type<TNative>;
    readonly mutable: boolean;
    readonly lifetime: Lifetime<TNative>;
    ownership?: OwnershipState;
    borrowCount?: number;
    mutableBorrowed?: boolean;
    /** Whether this is an external symbol (from imports or system libs) */
    isExternal?: boolean;
    isParameter?: boolean;
    /** Module-level variable stored in an LLVM global (`@name`) instead of a stack slot */
    isGlobal?: boolean;
    /** set on a narrowed shadow of a variable: the type it was declared with, which an assignment gives back */
    declaredType?: Type<TNative> | undefined;
    exported: boolean;
}

export enum OwnershipState
{
    Owned = 'owned',
    Moved = 'moved',
    Borrowed = 'borrowed',
    MutablyBorrowed = 'mutably-borrowed',
    Dropped = 'dropped',
}
