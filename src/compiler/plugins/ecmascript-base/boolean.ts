import { logicalAndType, logicalOrType } from '../operator-types/logical.js';
import { emitAnd, emitOr } from '../operator-emit/logical.js';
import { i1Type, type LLVMIRType, type LLVMIRValue } from "../../../llvm-adapter/llvm-ir-ast.js";
import { emitTruthiness } from "../../llvm/truthiness.js";
import type { LLVMCodeGenContext } from "../../llvm/codeGenContext.js";
import { booleanType, undefinedType, unknownType, type FunctionType, type Operator } from "../../semantic/plugins/type-inference/_types.js";
import { invertFacts, factsOf, wrapNarrow } from "../../semantic/plugins/type-inference/_narrowing.js";
import type { ExpressionLite } from "../../../parser/expressions/index.js";
import { TokenType } from "../../../shared/token-type.js";

const binaryFunction = {
    kind: 'function',
    // JS truthiness: any operands (objects, numbers, strings, unions with undefined) are conditions
    parameters: [
        { name: 'left', rest: false, optional: false, type: unknownType },
        { name: 'right', rest: false, optional: false, type: unknownType },
    ],
    returnType: booleanType
} satisfies FunctionType<LLVMIRType>;

const unaryFunction = {
    kind: 'function',
    parameters: [
        { name: 'operand', rest: false, optional: false, type: booleanType },
    ],
    returnType: booleanType
} satisfies FunctionType<LLVMIRType>;

export const booleanOperators: Operator<any, ExpressionLite>[] = [
    {
        ...binaryFunction,
        operator: '&&',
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
        ...unaryFunction,
        // JS truthiness: `!x` is valid for any operand (objects, strings, numbers, unions with null/undefined)
        parameters: [{ name: 'operand', rest: false, optional: false, type: unknownType }],
        operator: '!',
        tokenType: 'operator',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        narrow: (operandType) =>
        {
            const facts = factsOf(operandType);
            return facts.length ? wrapNarrow(booleanType, invertFacts(facts)) : undefined;
        },
        emit(context, value)
        {
            const truthy = emitTruthiness(value as LLVMIRValue, context as LLVMCodeGenContext);
            if (!truthy)
                return { error: `Cannot compute the truthiness of a value of type ${(value as LLVMIRValue).type.kind}` };
            const result = (context as LLVMCodeGenContext).nextSSA();
            (context as LLVMCodeGenContext).currentBlock!.instructions.push({ kind: 'binop', op: 'xor', result, type: i1Type, left: truthy, right: { kind: 'const-bool', value: true, type: i1Type } });
            return { kind: 'ssa', name: result, type: i1Type };
        },
    },
    {
        ...unaryFunction,
        // `void x`: the operand is evaluated, the value is `undefined`
        parameters: [{ name: 'operand', rest: false, optional: false, type: unknownType }],
        returnType: undefinedType,
        operator: 'void',
        tokenType: 'keyword',
        type: 'prefix',
        precedence: 90,
        associativity: 'right',
        parsingModes: ['expressions'],
        emit()
        {
            return { kind: 'const-null', type: { kind: 'ptr', to: { kind: 'i8' } }, undefinedLiteral: true } as unknown as LLVMIRValue;
        },
    }
] satisfies Operator<LLVMIRType, ExpressionLite>[];