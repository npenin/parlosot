import { emitLooseEquals, emitLooseNotEquals, emitStrictEquals, emitStrictNotEquals } from '../operator-emit/scalar.js';
import { bothOperands, type BinaryOperands } from '../../llvm/binary-operands.js';
import type { CompilerResult } from '../../llvm/emit-plugin.js';
import type { LLVMIRType } from "../../../llvm-adapter/llvm-ir-ast.js";
import type { ExpressionLite } from "../../../parser/expressions/expression.js";
import { ptr, u8, u16, u32, type FunctionType, type Operator, type Type } from "../../semantic/plugins/type-inference/_types.js";
import type { LLVMCodeGenContext } from "../../llvm/codeGenContext.js";
import { cast } from "../../llvm/plugins/slots.js";
import { discriminantNarrow } from "../../semantic/plugins/type-inference/_narrowing.js";
import { i1 } from "./i1.js";

const comparisonFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: ptr },
        { name: 'right', rest: false, optional: false, type: ptr },
    ],
    returnType: i1
} satisfies FunctionType<LLVMIRType>;

/** Pointer identity comparison (`a === b`), used by the runtime (Map / Set keys). */
export const ptrOperators = ([['===', emitStrictEquals], ['==', emitLooseEquals], ['!==', emitStrictNotEquals], ['!=', emitLooseNotEquals]] as const).map(([operator, emit]): Operator<LLVMIRType, ExpressionLite> => ({
    ...comparisonFunction,
    operator,
    emit,
    tokenType: 'operator',
    type: 'infix',
    associative: false,
    commutative: operator === '===' || operator === '==',
    distributive: false,
    transitive: false,
    precedence: 45,
    associativity: 'left',
    parsingModes: ['expressions'],
} as unknown as Operator<LLVMIRType, ExpressionLite>));

/**
 * Object identity (`a === b` on two values of the same class type). Declared generic so that the exact
 * overloads (number, string, ...) keep winning over it.
 */
export const identityOperators = ([['===', emitStrictEquals], ['==', emitLooseEquals], ['!==', emitStrictNotEquals], ['!=', emitLooseNotEquals]] as const).map(([operator, emit]): Operator<LLVMIRType, ExpressionLite> => ({
    kind: 'function',
    operator,
    emit,
    parameters: [
        { name: 'left', rest: false, optional: false, type: { kind: 'typeParam', name: 'T' } },
        { name: 'right', rest: false, optional: false, type: { kind: 'typeParam', name: 'T' } },
    ],
    typeParams: [{ kind: 'typeParam', name: 'T' }],
    returnType: i1,
    // `x.kind === 'lit'` narrows a discriminated union `x`
    narrow: (l: any, r: any, lk: any, rk: any, lookup: any, resolve: any) => discriminantNarrow(operator.startsWith('!'), l, r, lk, rk, lookup, resolve),
    tokenType: 'operator',
    type: 'infix',
    associative: false,
    commutative: false, // already symmetric
    distributive: false,
    transitive: false,
    precedence: 45,
    associativity: 'left',
    parsingModes: ['expressions'],
} as unknown as Operator<LLVMIRType, ExpressionLite>));

/** `RawPointer<T>`, for the operators below */
const pointerOfT = { kind: 'typeRef', name: 'RawPointer', typeArgs: [{ kind: 'typeParam', name: 'T' }] } as unknown as Type<LLVMIRType>;

/**
 * `p + n` on a `RawPointer<T>` and an unsigned count (`u8`, `u16`, `u32`): the pointer `n` elements of `T` further (a `getelementptr`).
 * What a view over part of a `TypedArray` is built from; the count is unsigned, so it never goes back before `p`.
 */
export const pointerOffsetOperators = [u8, u16, u32].map((count): Operator<LLVMIRType, ExpressionLite> => ({
    kind: 'function',
    operator: '+',
    parameters: [
        { name: 'pointer', rest: false, optional: false, type: pointerOfT },
        { name: 'count', rest: false, optional: false, type: count },
    ],
    typeParams: [{ kind: 'typeParam', name: 'T' }],
    returnType: pointerOfT,
    resultIsLeft: true,
    tokenType: 'operator',
    type: 'infix',
    follow: /(?!\+)/,
    associative: false,
    commutative: false,
    distributive: false,
    transitive: false,
    precedence: 60,
    associativity: 'left',
    parsingModes: ['expressions'],
    emit: emitPointerOffset,
} as unknown as Operator<LLVMIRType, ExpressionLite>));

function emitPointerOffset(context: LLVMCodeGenContext, operands: BinaryOperands): CompilerResult
{
    const values = bothOperands(operands);
    if ('failure' in values)
        return values.failure;
    const { left: pointer, right: count } = values;
    if (pointer.type.kind !== 'ptr')
        return context.pass(pointer);
    // (a `getelementptr` reads its index as signed: the unsigned count is widened with zeros)
    const widened = cast(context, 'zext', count, { kind: 'i64' });
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'gep', result, type: pointer.type.to, ptr: pointer, indices: [widened] });
    return context.pass({ kind: 'ssa', name: result, type: pointer.type });
}
