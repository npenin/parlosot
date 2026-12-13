
/**
 * Base interface for all statements.
 */

import type { Modifiers } from "../../compiler/plugins/statements/class-member-utils.js";
import type { Type, TypeParam } from "../../compiler/semantic/plugins/type-inference/_types.js";
import type { Located, MaybeLocated } from "../../shared/extensions.js";
import type { ExpressionLite } from "../expressions/expression.js";
import type { NewExpression } from "../expressions/new-expression.js";
import type { TypeExpression, SourceSpan } from "../types.js";
import type { ClassAccessor, ClassMethod, ClassProperty } from "./class-member-types.js";
import type { BorrowSyntax } from '../../shared/borrow-syntax.js';
export type { ClassProperty, ClassMethod, ClassAccessor } from "./class-member-types.js";

/**
 * Base statement interface - all statements must support the visitor pattern.
 * Each statement has an accept method that takes a visitor and context for code generation.
 */
export interface Statement extends MaybeLocated
{
    readonly statementKind: string;
    // readonly span?: SourceSpan;
}

export type Statements =
    VariableDeclaration<string> |
    IfStatement |
    WhileStatement |
    ForStatement |
    SwitchStatement |
    ReturnStatement |
    BreakStatement |
    ContinueStatement |
    BlockStatement |
    ExpressionStatement
    ;

/**
 * Visitor interface for statements during code generation.
 * Generator-agnostic: specific generators will provide their own implementations.
 */
export interface IStatementVisitor<TOutput>
{
    visitVariableDeclaration<TType>(stmt: VariableDeclaration<TType>, context: any): TOutput;
    visitIfStatement(stmt: IfStatement, context: any): TOutput;
    visitWhileStatement(stmt: WhileStatement, context: any): TOutput;
    visitForStatement(stmt: ForStatement, context: any): TOutput;
    visitSwitchStatement(stmt: SwitchStatement, context: any): TOutput;
    visitReturnStatement(stmt: ReturnStatement, context: any): TOutput;
    visitBreakStatement(stmt: BreakStatement, context: any): TOutput;
    visitContinueStatement(stmt: ContinueStatement, context: any): TOutput;
    visitBlockStatement(stmt: BlockStatement, context: any): TOutput;
    visitExpressionStatement(stmt: ExpressionStatement, context: any): TOutput;
    visitFunctionDeclaration<TType>(stmt: FunctionDeclaration<TType>, context: any): TOutput;
}

export type VariableDeclarationTarget<TType> = string | NewExpression<TType>;

export interface VariableDeclaration<TNative> extends Statement, VariableDeclarationNode<TNative>
{
    readonly statementKind: 'variable-declaration';
}
export interface VariableDeclarationNode<TNative>
{
    readonly name: VariableDeclarationTarget<TNative>;
    readonly mutable: boolean;
    /** declared with `const` (its literal type is kept); otherwise `let`/`var` widen literals */
    // readonly isConst?: boolean;
    readonly declaredType: Type<TNative> | undefined;
    readonly optional: boolean
    initializer: (ExpressionLite) | undefined;
    readonly exported: boolean;
    /** declared with `var`: function-scoped and hoisted (`hoistVarDeclarations` turns it into an assignment) */
    readonly isVar?: boolean;
    /** `inline let b: u8[16]`: the variable is the array's own storage */
    readonly inline?: boolean | undefined;
}

export interface IfStatement extends Statement
{
    readonly statementKind: 'if';
    condition: (ExpressionLite);
    thenBranch: (Statement);
    elseBranch?: (Statement) | undefined;
}

export interface WhileStatement extends Statement
{
    readonly statementKind: 'while';
    readonly condition: (ExpressionLite);
    readonly body: (Statement);
}
export interface TryStatement extends Statement
{
    readonly statementKind: 'try';
    readonly body: BlockStatement;
    /** `catch (e)`: the name bound to the thrown value (absent for `catch { }`) */
    readonly catchVariable?: string | undefined;
    readonly catchBody?: BlockStatement | undefined;
    readonly finallyBody?: BlockStatement | undefined;
}

export interface DoWhileStatement extends Statement
{
    readonly statementKind: 'do-while';
    readonly condition: (ExpressionLite);
    readonly body: (Statement);
}

/**
 * Traditional for loop: for (init; condition; increment) { ... }
 */
export interface TraditionalForStatement extends Statement
{
    readonly statementKind: 'for';
    readonly loopType: 'traditional';
    initializer: (Statement) | undefined;
    condition: (ExpressionLite) | undefined;
    increment: (ExpressionLite) | undefined;
    body: (Statement);
}

/**
 * For-in loop: for (const key in object) { ... }
 */
export interface ForInStatement extends Statement
{
    readonly statementKind: 'for';
    readonly loopType: 'for-in';
    readonly variable: VariableDeclarationTarget<any>;
    readonly mutable: boolean;
    object: (ExpressionLite);
    body: (Statement);
}

/**
 * For-of loop: for (const item of array) { ... }
 */
export interface ForOfStatement extends Statement
{
    readonly statementKind: 'for';
    readonly loopType: 'for-of';
    readonly variable: VariableDeclarationTarget<any>;
    readonly mutable: boolean;
    iterable: (ExpressionLite);
    body: (Statement);
}

/**
 * Union type for all for loop variants
 */
export type ForStatement = TraditionalForStatement | ForInStatement | ForOfStatement;

export interface SwitchStatement extends Statement
{
    readonly statementKind: 'switch';
    readonly expression: ExpressionLite;
    readonly cases: SwitchCase[];
    readonly defaultCase: Statement[] | undefined;
    /** set by type inference: the case patterns are already boolean tests (`subject === pattern`), not constants */
    readonly conditionCases?: boolean;
}

export interface SwitchCase
{
    readonly pattern: ExpressionLite;
    readonly body: Statement[];
    /** written `case p => ..`: runs its own body only. Written `case p:` it falls through to the next case, as in JavaScript. */
    readonly arrow?: boolean | undefined;
}

export interface ReturnStatement extends Statement
{
    readonly statementKind: 'return';
    readonly value: ExpressionLite | undefined;
}

export interface BreakStatement extends Statement
{
    readonly statementKind: 'break';
    readonly label?: string;
}

export interface ContinueStatement extends Statement
{
    readonly statementKind: 'continue';
    readonly label?: string;
}

export interface BlockStatement<TStatement extends Statement = Statement> extends Statement
{
    readonly statementKind: 'block';
    readonly statements: TStatement[];
    readonly variableDeclarationGroup?: boolean;
}

export interface ExpressionStatement<TExpression extends ExpressionLite = ExpressionLite> extends Statement
{
    readonly statementKind: 'expression';
    readonly expression: TExpression;
}

export interface FunctionSignature<TNative> extends ExpressionLite
{
    /** `function*` */
    readonly isGenerator?: boolean;
    readonly isArrow?: boolean;
    readonly type: 'function-declaration';
    readonly name: string;
    readonly parameters: ParameterDeclaration<TNative>[];
    returnType?: Type<TNative> | undefined;
    readonly generic?: TypeParam<TNative>[] | undefined;
    readonly exported: boolean;
    readonly isAsync: boolean;
    /** `owned function`: an ownership scope (see the ownership extension) */
    readonly isOwned?: boolean | undefined;
    /** `native function`: a C function (exact name, C ABI) */
    readonly isNative?: boolean | undefined;
    /** a `native function` without a body: defined by C or Rust */
    readonly isExternalDeclaration?: boolean | undefined;
    /** `inline function`: a pure function (inline-check.ts) whose body the LLVM backend puts where it is called */
    readonly isInline?: boolean | undefined;
    /** `): borrow(x) T`: the result is a reference into what these parameters borrow */
    readonly returnBorrow?: BorrowSyntax | undefined;
}

export interface ConstructorSignature<TNative> extends Statement
{
    readonly statementKind: 'constructor-declaration';
    readonly parameters: ParameterDeclaration<TNative>[];
    returnType?: Type<TNative> | undefined;
    readonly generic?: TypeParam<TNative>[] | undefined;
    readonly exported: boolean;
}

export interface FunctionDeclaration<TNative> extends FunctionSignature<TNative>
{
    readonly body: Located & BlockStatement;
}

export interface ConstructorDeclaration<TNative> extends ConstructorSignature<TNative>
{
    readonly body: Located & BlockStatement;
}


export interface ClassDeclaration<TNative> extends Statement
{
    readonly statementKind: 'class-declaration';
    readonly name: string;
    readonly modifiers: Modifiers;
    readonly properties: ClassProperty<Type<TNative>>[];
    readonly methods: (Located & ClassMethod<TNative>)[];
    readonly accessors: (Located & ClassAccessor<Type<TNative>>)[];
    readonly constructor: (Located & ClassMethod<TNative>) | undefined;
    readonly types?: TypeParam<TNative>[] | undefined;
    readonly extends?: ExpressionLite | undefined;
    readonly implements?: Type<TNative>[] | undefined;
    /** `[index: number]: T;` in the body: what indexing an instance gives */
    readonly indexSignature?: { keyType: Type<TNative>; valueType: Type<TNative> } | undefined;
}

export interface InterfaceDeclaration<TNative> extends Statement
{
    readonly statementKind: 'interface-declaration';
    readonly name: string;
    readonly extends: Type<TNative>[];
    readonly properties: InterfacePropertyDeclaration<Type<TNative>>[];
    readonly methods: MethodSignature<TNative>[];
    readonly types: TypeParam<TNative>[] | undefined;
    readonly constructors: ConstructorSignature<TNative>[] | undefined;
}

export interface PropertyDeclaration<TType> extends MaybeLocated
{
    readonly name: string;
    type: TType;
    readonly optional: boolean;
    readonly readonly: boolean;
}

export interface InterfacePropertyDeclaration<TType> extends PropertyDeclaration<TType>, Statement
{
    readonly statementKind: 'interface-property';
}

export interface MethodSignature<TNative> extends FunctionSignature<TNative>
{
}


export interface ParameterDeclaration<TType> extends VariableDeclarationNode<TType>, ExpressionLite
{
    /** `p: borrow readonly T` (shared) / `p: borrow T` (exclusive), in `owned` functions */
    readonly borrow?: 'shared' | 'exclusive' | undefined;
    readonly propertyModifiers?: Modifiers | undefined;
    type: 'parameter-declaration';
    readonly rest?: boolean | undefined;
}

/**
 * Program root node.
 */
export interface Program<TStatement extends Statement = Statement> 
{
    readonly statementKind: 'program';
    readonly statements: TStatement[];
}
