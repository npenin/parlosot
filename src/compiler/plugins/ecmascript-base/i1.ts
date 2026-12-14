import { logicalAndType, logicalOrType } from '../operator-types/logical.js';
import { emitAnd, emitOr } from '../operator-emit/logical.js';
import { i1Type, type LLVMIRType } from "../../../llvm-adapter/llvm-ir-ast.js";
import type { ExpressionLite } from "../../../parser/expressions/index.js";
import { booleanType, type FunctionType, type NativeType, type Operator } from "../../semantic/plugins/type-inference/_types.js";

export const i1 = { kind: 'native', native: i1Type } satisfies NativeType<LLVMIRType>

const binaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: i1 },
        { name: 'right', rest: false, optional: false, type: i1 },
    ],
    returnType: i1
} satisfies FunctionType<LLVMIRType>;

const unaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'operand', rest: false, optional: false, type: i1 },
    ],
    returnType: i1
} satisfies FunctionType<LLVMIRType>;

export const i1Operators: Operator<any, ExpressionLite>[] = [
    {
        ...binaryFunction, operator: '&&',
        emit: emitAnd,
        resultType: logicalAndType,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: true,
        distributive: false,
        precedence: 15,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
        shortCircuit: 'whenTrue',
    },
    {
        ...binaryFunction, operator: '||',
        emit: emitOr,
        resultType: logicalOrType,
        tokenType: 'operator',
        type: 'infix',
        associative: true,
        commutative: true,
        distributive: false,
        precedence: 10,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
        shortCircuit: 'whenFalse',
    },
    {
        ...unaryFunction, operator: '!',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
    },
    {
        ...unaryFunction, operator: '<>', returnType: booleanType,
        tokenType: 'operator',
        type: 'implicit',
        parsingModes: ['expressions'],
        precedence: 0,
    },
] satisfies Operator<LLVMIRType, ExpressionLite>[];