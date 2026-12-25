import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import { anyType, booleanType, stringType, type ClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';

/** the name a rewritten call has for the runtime class `StringReplacer` (string-replacer.tsn), whose module is compiled when the call is emitted */
export const stringReplacerName = '#StringReplacer';

/** Compile-time type of the class: what `replace` and `replaceAll` become when the replacement may be a function (string-pattern-calls.ts) */
export const stringReplacerType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'StringReplacer',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    constructors: [],
};

function declare(name: string, receiver: Type<any>, returnType: Type<any>, optional: boolean): void
{
    const parameters = [
        { name: 'receiver', optional: false, rest: false, type: receiver },
        { name: 'pattern', optional: false, rest: false, type: anyType },
        { name: 'replacement', optional: false, rest: false, type: anyType },
    ];
    if (optional)
        parameters.push({ name: 'optional', optional: false, rest: false, type: booleanType });
    stringReplacerType.staticType.properties.set(name, { optional: false, readonly: true, type: { kind: 'function', parameters, returnType } as Type<any> });
}
declare('replace', stringType, stringType, false);
declare('replaceAll', stringType, stringType, false);
// (the receiver is known at run time only)
declare('replaceOf', anyType, anyType, true);
declare('replaceAllOf', anyType, anyType, true);
