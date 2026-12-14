import { heldReference } from "../../../parser/expressions/held-reference-expression.js";
import { emitAdd, emitSubtract, emitMultiply, emitDivide, emitRemainder, emitExponent, emitBitAnd, emitBitOr, emitBitXor, emitShiftLeft, emitShiftRight, emitUnsignedShiftRight, emitLessThan, emitLessOrEqual, emitGreaterThan, emitGreaterOrEqual, emitLooseEquals, emitStrictEquals, emitLooseNotEquals, emitStrictNotEquals } from '../operator-emit/scalar.js';
import { coerceNumeric } from '../../llvm/numeric-coerce.js';
import { f64Type, i32Type, type LLVMIRType, type LLVMIRValue } from "../../../llvm-adapter/llvm-ir-ast.js";
import type { LLVMCodeGenContext } from "../../llvm/codeGenContext.js";
import { int32ToNumber, toInt32 } from "../../llvm/int32.js";
import { AssignmentExpression } from "../../../parser/expressions/assignment-expression.js";
import type { ExpressionLite } from "../../../parser/expressions/expression.js";
import { ConstantExpression, ExpressionType, NewExpression, ParameterExpression, UnaryExpression, type BinaryExpression } from "../../../parser/expressions/index.js";
import type { TypeExpression } from "../../../parser/types.js";
import type { Located } from "../../../shared/extensions.js";
import { anyType, booleanType, numberType, u32, u8, type FunctionType, type LiteralType, type NativeType, type Operator, type PrimitiveType, type Type } from "../../semantic/plugins/type-inference/_types.js";
import { i1 } from "./i1.js";
import { callValueFunction, isValuePointer } from "../../llvm/plugins/value-emit.js";

const binaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: numberType },
        { name: 'right', rest: false, optional: false, type: numberType },
    ],
    returnType: numberType
} satisfies FunctionType<LLVMIRType>;

const unaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'operand', rest: false, optional: false, type: numberType },
    ],
    returnType: numberType
} satisfies FunctionType<LLVMIRType>;

const comparisonFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: numberType },
        { name: 'right', rest: false, optional: false, type: numberType },
    ],
    returnType: booleanType
} satisfies FunctionType<LLVMIRType>;

export const numberOperators: Operator<any, ExpressionLite>[] = [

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
        ...binaryFunction, operator: '**',
        emit: emitExponent,
        tokenType: 'operator',
        type: 'infix',
        associative: false,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 80,
        associativity: 'right',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '^',
        emit: emitBitXor,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 25,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '<<',
        emit: emitShiftLeft,
        tokenType: 'operator',
        type: 'infix',
        associative: false,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 55,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '>>',
        emit: emitShiftRight,
        tokenType: 'operator',
        type: 'infix',
        associative: false,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 55,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...binaryFunction, operator: '>>>',
        emit: emitUnsignedShiftRight,
        tokenType: 'operator',
        type: 'infix',
        associative: false,
        commutative: false,
        distributive: false,
        transitive: false,
        precedence: 55,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
    },
    {
        ...unaryFunction, operator: '~',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            const bits = toInt32(operand, context);
            if (!bits)
                return { error: "Operand of '~' must be a number" };
            const result = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'binop', op: 'xor', result, type: i32Type, left: bits, right: { kind: 'const-int', value: -1, type: i32Type } });
            return int32ToNumber({ kind: 'ssa', name: result, type: i32Type }, context);
        },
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
        // follow: /(?!=)/,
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
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            const number = coerceNumeric(operand, f64Type, context);
            if (!number)
                return { error: "Operand of '-' must be a number" };
            const result = context.nextSSA();
            // (a multiplication, not `0 - x`: the sign of zero flips too)
            context.currentBlock!.instructions.push({ kind: 'binop', op: 'fmul', result, type: f64Type, left: number, right: { kind: 'const-float', value: -1, type: f64Type } });
            return { kind: 'ssa', name: result, type: f64Type };
        },
        replace(context, arg: (Located & ExpressionLite)): Located & ExpressionLite
        {
            if (arg.type !== 'unary')
                return arg;
            const { overloads } = arg as unknown as { overloads?: unknown };
            arg = (arg as Located & UnaryExpression).operand as Located & ExpressionLite;
            if (arg.type === 'binary' && (arg as Located & BinaryExpression).operator === 'as' &&
                (arg as Located & BinaryExpression<TypeExpression<Type<any>>>).right.internalType?.kind === 'primitive' &&
                ((arg as Located & BinaryExpression<TypeExpression<Type<any>>>).right.internalType as PrimitiveType).name === 'number')
                arg = (arg as Located & BinaryExpression<Located & ExpressionLite>).left;
            if (arg.type === 'const' && typeof (arg as Located & ConstantExpression<any>).value === 'number')
            {
                const newExp = Object.assign(new ConstantExpression(-((arg as Located & ConstantExpression<any>).value as number)), { loc: arg.loc });
                context.setType(newExp, { ...context.getType(arg)!, value: newExp.value } as LiteralType<any>);
                return newExp;
            }

            return Object.assign(new UnaryExpression(arg, '-'), { loc: arg.loc, overloads });
        }
    },
    // `+x`: ToNumber. On a number it is the number itself; on any other value (an `any`) ToNumber at run time
    {
        ...unaryFunction, operator: '+',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            return coerceNumeric(operand, f64Type, context) ?? { error: "Operand of '+' must be a number" };
        },
        replace(context, arg: (Located & ExpressionLite)): Located & ExpressionLite
        {
            if (arg.type !== 'unary')
                return arg;
            const { overloads } = arg as unknown as { overloads?: unknown };
            const operand = (arg as Located & UnaryExpression).operand as Located & ExpressionLite;
            if (operand.type === 'const' && typeof (operand as Located & ConstantExpression<any>).value === 'number')
                return operand;
            return Object.assign(new UnaryExpression(operand, '+'), { loc: arg.loc, overloads });
        }
    },
    {
        kind: 'function',
        parameters: [{ name: 'operand', rest: false, optional: false, type: anyType }],
        returnType: numberType,
        operator: '+',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        acceptsArguments: (argumentTypes: Type<any>[]) => argumentTypes.some(type => type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown')),
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            if (isValuePointer(operand.type))
                return callValueFunction(context, 'toDouble', [operand], f64Type);
            return coerceNumeric(operand, f64Type, context) ?? { error: "Operand of '+' must be a number" };
        },
    },
    {
        ...unaryFunction, operator: '<>',
        tokenType: 'operator',
        type: 'implicit',
        parsingModes: ['expressions'],
        precedence: 0,
        returnType: u32
    },
    // `+x`: ToNumber. On a number it is the number itself; on any other value (an `any`) ToNumber at run time
    {
        ...unaryFunction, operator: '+',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            return coerceNumeric(operand, f64Type, context) ?? { error: "Operand of '+' must be a number" };
        },
        replace(context, arg: (Located & ExpressionLite)): Located & ExpressionLite
        {
            if (arg.type !== 'unary')
                return arg;
            const { overloads } = arg as unknown as { overloads?: unknown };
            const operand = (arg as Located & UnaryExpression).operand as Located & ExpressionLite;
            if (operand.type === 'const' && typeof (operand as Located & ConstantExpression<any>).value === 'number')
                return operand;
            return Object.assign(new UnaryExpression(operand, '+'), { loc: arg.loc, overloads });
        }
    },
    {
        kind: 'function',
        parameters: [{ name: 'operand', rest: false, optional: false, type: anyType }],
        returnType: numberType,
        operator: '+',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        acceptsArguments: (argumentTypes: Type<any>[]) => argumentTypes.some(type => type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown')),
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            if (isValuePointer(operand.type))
                return callValueFunction(context, 'toDouble', [operand], f64Type);
            return coerceNumeric(operand, f64Type, context) ?? { error: "Operand of '+' must be a number" };
        },
    },
    {
        ...unaryFunction, operator: '<>',
        tokenType: 'operator',
        type: 'implicit',
        parsingModes: ['expressions'],
        precedence: 0,
        returnType: u8
    },
    // `+x`: ToNumber. On a number it is the number itself; on any other value (an `any`) ToNumber at run time
    {
        ...unaryFunction, operator: '+',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            return coerceNumeric(operand, f64Type, context) ?? { error: "Operand of '+' must be a number" };
        },
        replace(context, arg: (Located & ExpressionLite)): Located & ExpressionLite
        {
            if (arg.type !== 'unary')
                return arg;
            const { overloads } = arg as unknown as { overloads?: unknown };
            const operand = (arg as Located & UnaryExpression).operand as Located & ExpressionLite;
            if (operand.type === 'const' && typeof (operand as Located & ConstantExpression<any>).value === 'number')
                return operand;
            return Object.assign(new UnaryExpression(operand, '+'), { loc: arg.loc, overloads });
        }
    },
    {
        kind: 'function',
        parameters: [{ name: 'operand', rest: false, optional: false, type: anyType }],
        returnType: numberType,
        operator: '+',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        acceptsArguments: (argumentTypes: Type<any>[]) => argumentTypes.some(type => type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown')),
        emit(context: LLVMCodeGenContext, operand: LLVMIRValue)
        {
            if (isValuePointer(operand.type))
                return callValueFunction(context, 'toDouble', [operand], f64Type);
            return coerceNumeric(operand, f64Type, context) ?? { error: "Operand of '+' must be a number" };
        },
    },
    {
        ...unaryFunction, operator: '<>',
        tokenType: 'operator',
        type: 'implicit',
        parsingModes: ['expressions'],
        precedence: 0,
        returnType: i1
    },
] satisfies Operator<any, ExpressionLite>[];