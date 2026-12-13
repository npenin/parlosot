/**
 * Class member type definitions.
 * Defines all the types used by class members: properties, methods, constructors, and accessors.
 */

import type { Expression, ExpressionLite } from '../expressions/expression.js';
import type { BlockStatement, ParameterDeclaration, PropertyDeclaration, Statement } from './index.js';
import type { TypeExpression } from '../types.js';
import type { Type, TypeParam } from '../../compiler/semantic/plugins/type-inference/_types.js';
import type { Located } from '../../shared/extensions.js';

/**
 * Visibility modifiers for class members.
 */
export type MemberVisibility = 'public' | 'private' | 'protected';

/**
 * Class property member.
 */
export interface ClassProperty<TType> extends PropertyDeclaration<TType>
{
    /** `field: borrow readonly T` (shared) / `field: borrow T` (exclusive): set by the constructor from a borrow parameter */
    borrow?: 'shared' | 'exclusive' | undefined;
    readonly statementKind: 'class-property';
    readonly visibility: MemberVisibility;
    readonly static: boolean;
    readonly readonly: boolean;
    /** `inline id: u8[33]`: stored inside the struct (a native class), so the layout is the C one */
    readonly inline?: boolean | undefined;
    initializer?: ExpressionLite | undefined;
}

/**
 * Class method member.
 */
export interface ClassMethod<TNative> extends ExpressionLite
{
    // (the members of `FunctionSignature` but `exported`, spelled out: a mapped `Omit` is not resolved by the natively compiled compiler)
    readonly type: 'function-declaration';
    readonly name: string;
    readonly parameters: ParameterDeclaration<TNative>[];
    returnType?: Type<TNative> | undefined;
    readonly generic?: TypeParam<TNative>[] | undefined;
    readonly isAsync: boolean;
    readonly visibility: MemberVisibility;
    readonly static: boolean;
    /** `*name() {}` */
    readonly isGenerator?: boolean;
    readonly body?: Located & BlockStatement | undefined;
    /** `static inline name()`: see `FunctionSignature.isInline` */
    readonly isInline?: boolean | undefined;
}

/**
 * Class accessor (getter or setter).
 */
export interface ClassAccessor<TType> extends Statement
{
    readonly statementKind: 'class-accessor';
    readonly kind: 'get' | 'set';
    readonly name: string;
    readonly type: TType;
    readonly visibility: MemberVisibility;
    readonly static: boolean;
    readonly body?: BlockStatement | undefined;
    readonly isAbstract?: boolean | undefined;
    /** a setter's parameter list (`set x(v: T)`) */
    readonly parameters?: any[] | undefined;
    readonly returnType?: TType | undefined;
}

/**
 * Union type for all class members.
 */
export type ClassMember<TNative> =
    | ClassProperty<Type<TNative>>
    | ClassMethod<TNative>
    | ClassAccessor<Type<TNative>>
