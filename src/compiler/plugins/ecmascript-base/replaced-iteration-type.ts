import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { CallExpression, ConstantExpression, ParameterExpression } from '../../../parser/expressions/index.js';
import { anyType, ArrayClassType, numberType, stringType, type ClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';

/** the name a written call has for the runtime class `ReplacedIteration` (replaced-iteration.tsn), whose module is compiled when the call is emitted */
export const replacedIterationName = '#ReplacedIteration';

const method = (parameters: [string, Type<any>][], returnType: Type<any>) =>
    ({ optional: false, readonly: true, type: { kind: 'function', parameters: parameters.map(([name, type]) => ({ name, optional: false, rest: false, type })), returnType } as Type<any> });

const arrayOfAny = { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [anyType] } as Type<any>;

/** Compile-time type of the class: iteration in a program that may have replaced a `[Symbol.iterator]` of a built-in prototype */
export const replacedIterationType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'ReplacedIteration',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: {
        kind: 'object', callSignatures: [],
        properties: new Map<PropertyKey, any>([['first', method([['value', anyType], ['count', numberType]], arrayOfAny)], ['copy', method([['value', anyType]], arrayOfAny)], ['begin', method([['value', anyType], ['name', stringType]], anyType)]]),
    },
    constructors: [],
};

/** `ReplacedIteration.<step>(value, argument)` */
export function replacedIterationCall(step: 'first' | 'begin' | 'copy', value: unknown, argument: ExpressionLite | undefined, loc: unknown): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    return at(Object.assign(new CallExpression(at(new ParameterExpression(replacedIterationName)) as never, at(new ConstantExpression(step)) as never,
        (argument ? [value, argument] : [value]) as never, false), { unimported: true }));
}
