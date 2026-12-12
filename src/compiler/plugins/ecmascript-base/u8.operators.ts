import { u8 } from "../../semantic/plugins/type-inference/_types.js";
import { integerOperators } from "./u32.operators.js";

/** the operators of the native unsigned byte */
export const u8Operators = integerOperators(u8);
