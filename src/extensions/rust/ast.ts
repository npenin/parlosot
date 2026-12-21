import type { BinaryExpression, ExpressionLite, UnaryExpression } from '../../parser/expressions/index.js';
import type { SourcePosition, SourceSpan } from '../../parser/types.js';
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

export interface FunctionItem
{
    statementKind: 'rust-fn';
    name: string;
    parameters: { name: string; mutable: boolean; type: RustType; local?: Local }[];
    returnType: RustType;
    /** none for a C function (`extern "C" { fn f(); }`) */
    body?: Block;
    loc: SourceSpan;
}

export interface ConstantItem
{
    statementKind: 'rust-const';
    name: string;
    type: RustType;
    value: Expression;
    loc: SourceSpan;
}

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

export type RustNode = Expression | Binary | Unary | FunctionItem | ConstantItem | LetStatement | ExpressionStatement;

/** where an expression starts: the generic infix plugin records where its operator is */
export function startOf(node: unknown): SourcePosition
{
    const binary = node as Binary & { parenthesis?: SourcePosition };
    if (binary.parenthesis)
        return binary.parenthesis;
    return binary.type as string === 'binary' ? startOf(binary.left) : (node as { loc: SourceSpan }).loc.start;
}
