import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import { CallExpression, ConstantExpression, ParameterExpression } from '../../../parser/expressions/index.js';
import { anyType, ArrayClassType, booleanType, numberType, type ClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';

/** the name a written call has for the runtime class `AnyIteration` (any-iteration.tsn), whose module is compiled when the call is emitted */
export const anyIterationName = '#AnyIteration';

const method = (parameter: string, returnType: Type<any>) =>
    ({ optional: false, readonly: true, type: { kind: 'function', parameters: [{ name: parameter, optional: false, rest: false, type: anyType }], returnType } as Type<any> });

const arrayOfAny = { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [anyType] } as Type<any>;

/** Compile-time type of the class: what walks a value only known at run time, for a `for..of` that is written out in steps */
export const anyIterationType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'AnyIteration',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: {
        kind: 'object', callSignatures: [],
        properties: new Map<PropertyKey, any>([['begin', method('value', anyType)], ['advance', method('walk', booleanType)], ['element', method('walk', anyType)],
            ['list', method('value', arrayOfAny)], ['elements', method('value', arrayOfAny)], ['pairs', method('value', arrayOfAny)], ['copy', method('value', arrayOfAny)],
            ['indexed', { optional: false, readonly: true, type: { kind: 'function', parameters: [{ name: 'value', optional: false, rest: false, type: anyType }, { name: 'count', optional: false, rest: false, type: numberType }], returnType: anyType } as Type<any> }]]),
    },
    constructors: [],
};

/** `AnyIteration.<step>(argument)`; `count` only for `indexed` */
export function iterationCall(step: 'begin' | 'advance' | 'element' | 'list' | 'elements' | 'pairs' | 'copy' | 'indexed', argument: unknown, loc: unknown, count?: number): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    return at(Object.assign(new CallExpression(at(new ParameterExpression(anyIterationName)) as never, at(new ConstantExpression(step)) as never, (count === undefined ? [argument] : [argument, at(new ConstantExpression(count))]) as never, false), { unimported: true }));
}
