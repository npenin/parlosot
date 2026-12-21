import type { BinaryExpression, ExpressionLite, UnaryExpression } from '../../parser/expressions/index.js';
import type { SourcePosition, SourceSpan } from '../../parser/types.js';
import type { Module } from './modules.js';
import type { RustOperator } from './operators.js';
import type { RustType } from './types.js';

/** what a name stands for once the checker resolved it */
export interface Local
{
    kind: 'local';
    name: string;
    type: RustType;
    mutable: boolean;
    parameter: boolean;
}

/** who can name an item: everyone (`pub`), a module and what is in it (`pub(super)`), or, without it, its own module */
export type Visibility = 'pub' | string[] | undefined;

interface Item
{
    name: string;
    visibility?: Visibility;
    /** the symbol of what is generated for it, set when the items are collected */
    symbol?: string;
    /** the module it is written in: where its paths start */
    module?: Module;
    loc: SourceSpan;
}

export interface FunctionItem extends Item
{
    statementKind: 'rust-fn';
    unsafe?: boolean;
    /** `const fn` */
    constant?: boolean;
    inline?: 'hint' | 'never';
    cold?: boolean;
    parameters: { name: string; mutable: boolean; type: RustType; local?: Local }[];
    returnType: RustType;
    /** none for a C function (`extern "C" { fn f(); }`) */
    body?: Block;
}

export interface ConstantItem extends Item
{
    statementKind: 'rust-const';
    type: RustType;
    value: Expression;
}

export interface StaticItem extends Item
{
    statementKind: 'rust-static';
    mutable: boolean;
    type: RustType;
    value: Expression;
}

export interface TypeAlias extends Item
{
    statementKind: 'rust-type';
    type: RustType;
}

export interface ModuleItem extends Item
{
    statementKind: 'rust-mod';
    items: RustItem[];
}

/** one name (or `*`) a `use` brings in; `use a::{b, c as d}` is two */
export interface UseItem extends Item
{
    statementKind: 'rust-use';
    path: string[];
    glob?: boolean;
    /** `use a::{}`: only the path has to exist */
    empty?: boolean;
    /** `use a::{self}` */
    moduleOnly?: boolean;
    /** starts with `::` */
    global?: boolean;
}

export type RustItem = FunctionItem | ConstantItem | StaticItem | TypeAlias | ModuleItem | UseItem;

export interface LetStatement
{
    statementKind: 'rust-let';
    name: string;
    mutable: boolean;
    type?: RustType;
    init?: Expression;
    local?: Local;
    loc: SourceSpan;
}

export interface ExpressionStatement
{
    statementKind: 'rust-expression';
    expression: Expression;
    semicolon: boolean;
    loc: SourceSpan;
}

export interface Block
{
    type: 'rust-block';
    statements: (LetStatement | ExpressionStatement)[];
    /** the items of the block: they are visible in all of it */
    items?: RustItem[];
    /** where the names of those items are */
    scope?: Module;
    tail?: Expression;
    /** `unsafe { … }`: the only place that may call a C function */
    unsafe?: boolean;
    loc: SourceSpan;
}

export type Binary = BinaryExpression<ExpressionLite> & { loc: SourceSpan; overloads: RustOperator[] };
export type Unary = UnaryExpression & { loc: SourceSpan; overloads: RustOperator[] };

export type Expression =
    | { type: 'rust-literal'; literal: 'int' | 'float' | 'bool' | 'char'; value: bigint | number | boolean; suffix?: RustType; loc: SourceSpan }
    | { type: 'rust-path'; path: string[]; loc: SourceSpan }
    | { type: 'rust-unit'; loc: SourceSpan }
    | { type: 'rust-call'; callee: Expression; args: Expression[]; loc: SourceSpan }
    | { type: 'rust-if'; condition: Expression; then: Block; else?: Expression; loc: SourceSpan }
    | { type: 'rust-while'; condition: Expression; body: Block; label?: string; loc: SourceSpan }
    | { type: 'rust-loop'; body: Block; label?: string; loc: SourceSpan }
    | { type: 'rust-break'; label?: string; value?: Expression; loc: SourceSpan }
    | { type: 'rust-continue'; label?: string; loc: SourceSpan }
    | { type: 'rust-return'; value?: Expression; loc: SourceSpan }
    | Block;

export type RustNode = Expression | Binary | Unary | RustItem | LetStatement | ExpressionStatement;

/** where an expression starts: the generic infix plugin records where its operator is */
export function startOf(node: unknown): SourcePosition
{
    const binary = node as Binary & { parenthesis?: SourcePosition };
    if (binary.parenthesis)
        return binary.parenthesis;
    return binary.type as string === 'binary' ? startOf(binary.left) : (node as { loc: SourceSpan }).loc.start;
}
