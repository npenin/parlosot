/** A leaf module: `number-runtime.ts` uses the type while the string operators, which use the number runtime, are loading. */
import type { LLVMIRType } from "../../../llvm-adapter/llvm-ir-ast.js";
import type { ClassType } from "../../semantic/plugins/type-inference/_types.js";

/** Compile-time marker of the `ECMAScriptString` class as the receiver of a lowered string call (`ECMAScriptString.concat(a, b)`); the llvm-string-usage phase swaps it for the `#ECMAScriptString` import alias */
export const ECMAScriptStringMarker: object = { name: 'ECMAScriptString' };

/** Compile-time type of the `ECMAScriptString` runtime class (as referenced by lowered string calls). */
export const ecmascriptStringType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'ECMAScriptString',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    constructors: [],
};
