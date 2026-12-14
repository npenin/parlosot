import type { ExpressionLite } from "../../../parser/expressions/expression.js";
import { i64, u64, type Operator } from "../../semantic/plugins/type-inference/_types.js";
import { integerOperators } from "./u32.operators.js";
import { emitBitXor, emitShiftLeft, emitShiftRight } from "../operator-emit/scalar.js";

/** the operators of the native 64 bit integers (the bits of a `number` seen as an integer, `bitcast`) */
export const u64Operators: Operator<any, ExpressionLite>[] = [...integerOperators(u64), ...xorAndShifts()];
export const i64Operators = integerOperators(i64);

/** `^`, `<<` and `>>` (logical) of a `u64` / `usize` */
function xorAndShifts(): Operator<any, ExpressionLite>[]
{
    return ([['^', 25, true, emitBitXor], ['<<', 55, false, emitShiftLeft], ['>>', 55, false, emitShiftRight]] as const).map(([operator, precedence, commutative, emit]) => ({
        emit,
        kind: 'function',
        tokenType: 'operator',
        type: 'infix',
        operator,
        precedence,
        commutative,
        associative: commutative,
        associativity: 'left',
        distributive: false,
        assignable: true,
        parsingModes: ['expressions'],
        parameters: [
            { name: 'left', rest: false, optional: false, type: u64 },
            { name: 'right', rest: false, optional: false, type: u64 },
        ],
        returnType: u64,
    } as unknown as Operator<any, ExpressionLite>));
}
