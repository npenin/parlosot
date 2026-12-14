import { heldReference } from "../../../parser/expressions/held-reference-expression.js";
import { emitAdd, emitSubtract, emitMultiply, emitDivide, emitRemainder, emitBitAnd, emitBitOr, emitLessThan, emitLessOrEqual, emitGreaterThan, emitGreaterOrEqual, emitLooseEquals, emitStrictEquals, emitLooseNotEquals, emitStrictNotEquals } from '../operator-emit/scalar.js';
import type { LLVMIRType } from "../../../llvm-adapter/llvm-ir-ast.js";
import type { AssignmentExpression } from "../../../parser/expressions/assignment-expression.js";
import type { ExpressionLite } from "../../../parser/expressions/expression.js";
import { ConstantExpression, ExpressionType, UnaryExpression, type BinaryExpression } from "../../../parser/expressions/index.js";
import type { TypeExpression } from "../../../parser/types.js";
import type { Located } from "../../../shared/extensions.js";
import { numberType, u32, type FunctionType, type NativeType, type Operator, type Type } from "../../semantic/plugins/type-inference/_types.js";
import { i1 } from "./i1.js";

/** The arithmetic, comparison and increment operators of one native integer type (`u8`, `u32`, `u64`, `i64`): the same declarations for each. */
export function integerOperators(integer: NativeType<LLVMIRType>): Operator<any, ExpressionLite>[]
{
    const binaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: integer },
        { name: 'right', rest: false, optional: false, type: integer },
    ],
    returnType: integer
} satisfies FunctionType<LLVMIRType>;

    const unaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'operand', rest: false, optional: false, type: integer },
    ],
    returnType: integer
} satisfies FunctionType<LLVMIRType>;

    const comparisonFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: integer },
        { name: 'right', rest: false, optional: false, type: integer },
    ],
    returnType: i1
} satisfies FunctionType<LLVMIRType>;

    return [

    {
        ...binaryFunction, operator: '+',
        emit: emitAdd,
        tokenType: 'operator',
        type: 'infix',
        follow: /(?!\+)/,
        associative: true,
        commutative: true,
        distributive: false,
        transitive: false,
        precedence: 60,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '-',
        emit: emitSubtract,
        tokenType: 'operator',
        type: 'infix',
        follow: /(?!-)/,
        associative: true,
        commutative: true,
        distributive: false,
        transitive: false,
        precedence: 60,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '*',
        emit: emitMultiply,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!\*)/,
        associative: true,
        commutative: true,
        distributive: true,
        transitive: false,
        precedence: 70,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '/',
        emit: emitDivide,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!\/)/,
        associative: true,
        commutative: true,
        distributive: true,
        transitive: false,
        precedence: 70,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '%',
        emit: emitRemainder,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!%)/,
        associative: false,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 70,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '&',
        emit: emitBitAnd,
        tokenType: 'operator',
        type: 'infix',
        follow: /(?!&)/,
        associative: true,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 30,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '|',
        emit: emitBitOr,
        tokenType: 'operator',
        type: 'infix',
        follow: /(?!\|)/,
        associative: true,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 20,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...comparisonFunction, operator: '>',
        emit: emitGreaterThan,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!>)/,
        associative: true,
        commutative: false,
        distributive: false,
        transitive: true,
        precedence: 50,
        associativity: 'left',
        parsingModes: ['expressions'],
    },
    {
        ...comparisonFunction, operator: '>=',
        emit: emitGreaterOrEqual,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: false,
        distributive: false,
        transitive: true,
        precedence: 50,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...comparisonFunction, operator: '<',
        emit: emitLessThan,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!<)/,
        associative: true,
        commutative: false,
        distributive: false,
        transitive: true,
        precedence: 50,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...comparisonFunction, operator: '<=',
        emit: emitLessOrEqual,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: false,
        distributive: false,
        transitive: true,
        precedence: 50,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...comparisonFunction, operator: '==',
        emit: emitLooseEquals,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!=)/,
        associative: true,
        commutative: true,
        distributive: false,
        transitive: true,
        precedence: 45,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...comparisonFunction, operator: '===',
        emit: emitStrictEquals,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: true,
        distributive: false,
        transitive: true,
        precedence: 45,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...comparisonFunction, operator: '!=',
        emit: emitLooseNotEquals,
        tokenType: 'operator',
        type: 'infix',
        // follow: /(?!=)/,
        associative: true,
        commutative: true,
        distributive: false,
        transitive: true,
        precedence: 45,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...comparisonFunction, operator: '!==',
        emit: emitStrictNotEquals,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: true,
        distributive: false,
        transitive: true,
        precedence: 45,
        associativity: 'left',
        parsingModes: ['expressions']
    },
    {
        ...unaryFunction, operator: '++',
        tokenType: 'operator',
        type: 'suffix',
        precedence: 25,
        associativity: 'left',
        parsingModes: ['expressions'],
        replace(_context, arg: Located & UnaryExpression): Located & ExpressionLite
        {
            return heldReference(arg.operand, {
                type: ExpressionType.AssignmentExpression,
                postfix: true,
                left: arg.operand,
                right:
                    {
                        type: ExpressionType.BinaryExpression,
                        operator: '+',
                        left: arg.operand,
                        right: new ConstantExpression(1),
                        loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
                    } as Located & BinaryExpression<ExpressionLite>,
                loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
            } as Located & AssignmentExpression<ExpressionLite>);
        }
    },
    {
        ...unaryFunction, operator: '++',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 25,
        associativity: 'right',
        parsingModes: ['expressions'],
        replace(_context, arg: Located & UnaryExpression): Located & ExpressionLite
        {
            return heldReference(arg.operand, {
                type: ExpressionType.AssignmentExpression,
                left: arg.operand,
                right:
                    {
                        type: ExpressionType.BinaryExpression,
                        operator: '+',
                        left: arg.operand,
                        right: new ConstantExpression(1),
                        loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
                    } as Located & BinaryExpression<ExpressionLite>,
                loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
            } as Located & AssignmentExpression<ExpressionLite>);
        }
    },
    {
        ...unaryFunction, operator: '--',
        tokenType: 'operator',
        type: 'suffix',
        precedence: 25,
        associativity: 'left',
        parsingModes: ['expressions'],
        replace(_context, arg: Located & UnaryExpression): Located & ExpressionLite
        {
            return heldReference(arg.operand, {
                type: ExpressionType.AssignmentExpression,
                postfix: true,
                left: arg.operand,
                right:
                    {
                        type: ExpressionType.BinaryExpression,
                        operator: '-',
                        left: arg.operand,
                        right: new ConstantExpression(1),
                        loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
                    } as Located & BinaryExpression<ExpressionLite>,
                loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
            } as Located & AssignmentExpression<ExpressionLite>);
        }
    },
    {
        ...unaryFunction, operator: '--',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 25,
        associativity: 'right',
        parsingModes: ['expressions'],
        replace(_context, arg: Located & UnaryExpression): Located & ExpressionLite
        {
            return heldReference(arg.operand, {
                type: ExpressionType.AssignmentExpression,
                left: arg.operand,
                right:
                    {
                        type: ExpressionType.BinaryExpression,
                        operator: '-',
                        left: arg.operand,
                        right: new ConstantExpression(1),
                        loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
                    } as Located & BinaryExpression<ExpressionLite>,
                loc: { start: arg!.loc.end, end: { ...arg!.loc.end, column: arg!.loc.end.column + 2 } }
            } as Located & AssignmentExpression<ExpressionLite>);
        }
    },
    {
        ...unaryFunction, operator: '-',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        replace(_context, arg: (Located & ExpressionLite)): Located & ExpressionLite
        {
            if (arg.type !== 'unary')
                return arg;
            arg = (arg as Located & UnaryExpression).operand as Located & ExpressionLite;
            if (arg.type === 'binary' && (arg as Located & BinaryExpression).operator === 'as' && (arg as Located & BinaryExpression<TypeExpression<Type<any>>>).right.internalType?.kind === 'native' && ((arg as Located & BinaryExpression<TypeExpression<Type<any>>>).right.internalType as NativeType<any>).native === 'u32')
                arg = (arg as Located & BinaryExpression<Located & ExpressionLite>).left;
            if (arg.type === 'const' && typeof (arg as Located & ConstantExpression<any>).value === 'number')
                return Object.assign(new ConstantExpression(-((arg as Located & ConstantExpression<any>).value as number)), { loc: arg.loc });

            return Object.assign(new UnaryExpression(arg, '-'), { loc: arg.loc });
        }
    },
    {
        ...unaryFunction, operator: '<>',
        tokenType: 'operator',
        type: 'implicit',
        parsingModes: ['expressions'],
        precedence: 0,
        returnType: numberType
    },
    {
        ...unaryFunction, operator: '<>',
        tokenType: 'operator',
        type: 'implicit',
        parsingModes: ['expressions'],
        precedence: 0,
        returnType: i1
    },
] satisfies Operator<LLVMIRType, ExpressionLite>[];
}

/** `+`, `-`, comparisons, `++` ... on the native unsigned 32 bit integer */
export const u32Operators = integerOperators(u32);
