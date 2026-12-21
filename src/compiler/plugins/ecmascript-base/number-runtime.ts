import type { LLVMIRType } from "../../../llvm-adapter/llvm-ir-ast.js";
import { numberType, stringType, type ClassType } from "../../semantic/plugins/type-inference/_types.js";
import { ecmascriptStringType } from "./string-type.js";

/**
 * Compile-time marker for the `NumberRuntime` class (see number-string.tsn).
 * `(n).toString()` is desugared in inferType to `<marker>.toString(n)` (with a radix, `<marker>.toStringRadix(n, radix)`); the llvm-string-usage
 * phase then swaps the marker for the `#NumberRuntime` import alias.
 */
export const NumberRuntimeMarker: object = { name: 'NumberRuntime' };

export const numberRuntimeType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'NumberRuntime',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    constructors: [],
};
numberRuntimeType.staticType.properties.set('toString', {
    optional: false,
    readonly: true,
    type: {
        kind: 'function',
        parameters: [{ name: 'value', optional: false, rest: false, type: numberType }],
        returnType: stringType,
    },
});
numberRuntimeType.staticType.properties.set('toStringRadix', {
    optional: false,
    readonly: true,
    type: {
        kind: 'function',
        parameters: [
            { name: 'value', optional: false, rest: false, type: numberType },
            { name: 'radix', optional: false, rest: false, type: numberType },
        ],
        returnType: stringType,
    },
});
for (const name of ['fromCharCode', 'fromCodePoint'])
    numberRuntimeType.staticType.properties.set(name, {
        optional: false,
        readonly: true,
        type: {
            kind: 'function',
            parameters: [{ name: 'code', optional: false, rest: false, type: numberType }],
            returnType: stringType,
        },
    });
numberRuntimeType.staticType.properties.set('parseInt', {
    optional: false,
    readonly: true,
    type: {
        kind: 'function',
        parameters: [
            { name: 'text', optional: false, rest: false, type: ecmascriptStringType },
            { name: 'radix', optional: false, rest: false, type: numberType },
        ],
        returnType: numberType,
    },
});
for (const name of ['parseFloat', 'toNumber'])
    numberRuntimeType.staticType.properties.set(name, {
        optional: false,
        readonly: true,
        type: { kind: 'function', parameters: [{ name: 'text', optional: false, rest: false, type: ecmascriptStringType }], returnType: numberType },
    });
