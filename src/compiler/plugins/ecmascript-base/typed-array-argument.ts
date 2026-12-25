import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { CallExpression, ConstantExpression, ParameterExpression } from '../../../parser/expressions/index.js';
import { templateOf } from '../../runtime-classes.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { anyType, numberType, undefinedType, type ClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';

/** the name a written call has for the runtime class `TypedArraySource` (typed-array-source.tsn), whose module is compiled when the call is emitted */
export const typedArraySourceName = '#TypedArraySource';

/** Compile-time type of the class: what makes the buffer of a typed array from a value (`bufferForElements` says what the call returns) */
export const typedArraySourceType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'TypedArraySource',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: {
        kind: 'object', callSignatures: [],
        properties: new Map<PropertyKey, any>([['buffer', {
            optional: false, readonly: true, type: {
                kind: 'function', returnType: anyType,
                parameters: [{ name: 'value', optional: false, rest: false, type: anyType }, { name: 'format', optional: false, rest: false, type: numberType }],
            } as Type<any>,
        }]]),
    },
    constructors: [],
};

/** whether the constructor of `TypedArray` takes the value as it is: a length or a buffer */
function isTaken(type: Type<any> | undefined, bufferName: string): boolean
{
    switch (type?.kind)
    {
        case undefined:
        case 'native':
            return true;
        case 'primitive':
            return type.name === numberType.name || type.name === undefinedType.name;
        case 'literal':
            return typeof type.value === 'number';
        case 'union':
            return type.members.every(member => isTaken(member, bufferName));
        case 'typeRef':
            return type.name === bufferName || type.base?.kind === 'class' && type.base.name === bufferName;
        case 'class':
            return type.name === bufferName;
        default:
            return false;
    }
}

/** what a `TypedArray` records of its elements, from their type's name: width * 4, +2 real, +1 signed (`elementFormat`) */
function formatOf(element: string): number | undefined
{
    if (element === 'float' || element === 'f32')
        return 18;
    if (element === 'double' || element === 'f64')
        return 34;
    const integer = /^([iu])(8|16|32|64)$/.exec(element);
    return integer ? Number(integer[2]) / 2 + (integer[1] === 'i' ? 1 : 0) : undefined;
}

/**
 * `new Uint8Array(x)` where `x` is no length and no buffer, or where only its value says so: the runtime makes a buffer of its elements
 * (typed-array-source.tsn), which the constructor takes;
 * `collected` gives those of a typed collection as an array. `undefined` when `x` is handed over as it is, and for any other class.
 */
export function bufferForElements(constructed: Type<any> | undefined, argument: ExpressionLite, type: Type<any> | undefined, context: TypeInferenceContext<any>,
    infer: (node: ExpressionLite) => ExpressionLite, collected: () => ExpressionLite | undefined): ExpressionLite | undefined
{
    if (constructed?.kind !== 'class' || templateOf(constructed.name) !== 'TypedArray' || constructed.instanceType.kind !== 'object')
        return undefined;
    const format = formatOf(constructed.name.slice(constructed.name.indexOf('$') + 1));
    const buffer = constructed.instanceType.properties.get('buffer')?.type as Type<any> | undefined;
    // inferred again (`[...new Uint8Array([1])]`): already converted, and only its type is set anew
    if (buffer && (argument as { makesBuffer?: boolean }).makesBuffer)
    {
        context.setType(argument, buffer);
        return undefined;
    }
    // (a written `null` has the type of `undefined`; the constructor would take it for a buffer)
    const isNull = (argument as { isNull?: boolean }).isNull;
    if (!format || !buffer || !isNull && isTaken(type, buffer.kind === 'class' || buffer.kind === 'typeRef' ? String(buffer.name) : ''))
        return undefined;
    const loc = (argument as { loc?: unknown }).loc;
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const call = infer(at(Object.assign(new CallExpression(at(new ParameterExpression(typedArraySourceName)) as never, at(new ConstantExpression('buffer')) as never,
        [collected() ?? argument, at(new ConstantExpression(format))] as never, false), { unimported: true })) as unknown as ExpressionLite);
    context.setType(call, buffer);
    return Object.assign(call, { makesBuffer: true });
}
