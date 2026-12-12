import { i64, u64 } from "../../semantic/plugins/type-inference/_types.js";
import { integerOperators } from "./u32.operators.js";

/** the operators of the native 64 bit integers (the bits of a `number` seen as an integer, `bitcast`) */
export const u64Operators = integerOperators(u64);
export const i64Operators = integerOperators(i64);
