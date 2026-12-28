import { AsExpression } from '../../../parser/plugins/as-operator-plugin.js';
import { ConstantExpression } from '../../../parser/expressions/index.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { arrayLayoutOf } from '../../semantic/plugins/type-inference/_implicit-casts.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { pathTo, writtenIterationOf, type WrittenIteration } from '../../semantic/plugins/type-inference/_written-iteration.js';
import { anyType, ArrayClassType, arrayElementOf, nullType, undefinedType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { iterationCall } from './any-iteration-type.js';
import { asIndexed } from './pattern-source.js';
import { isString, spreadAsArray } from './any-spread.js';
import { replacedIterationCall } from './replaced-iteration-type.js';
import { isReplaceableOwner, seesReplacedIterators, type InferNode } from './written-calls.js';

const isAbsent = (type: Type<any>): boolean => type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);

/** whether a value of this type is iterated through a built-in prototype the program may have changed */
export function isIterated(type: Type<any> | undefined, context: TypeInferenceContext<any>): boolean
{
    return !!type && seesReplacedIterators(context) && hasReplaceableIterator(type, context);
}

/** whether a value of this type has its iterator from a built-in prototype */
export function hasReplaceableIterator(type: Type<any>, context: TypeInferenceContext<any>): boolean
{
    const present = type.kind === 'union' ? type.members.filter(member => !isAbsent(member as Type<any>)) : [type];
    const held = present.length === 1 ? present[0] as Type<any> : type;
    return isString(held) || held.kind === 'tuple' || !!arrayElementOf(held) || !!arrayLayoutOf(held, context)?.raw || isReplaceableOwner(held);
}

/**
 * `listed`, an array of what `source` gives when nothing was replaced (often `source` itself): the first `count` elements, or all for -1, that the
 * iterator the program put in its prototype gives, if it did. `sourceType`: the type of `source`.
 */
export function asIterated(listed: ExpressionLite, source: ExpressionLite, sourceType: Type<any> | undefined, count: number, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite
{
    if (writtenIterationOf(listed) || !isIterated(sourceType, context))
        return listed;
    // (plain JavaScript has no type to keep)
    if (isJavaScriptModule(context))
        return speaksForItself(context.getType(source), context) ? noted(source, source, count, context, arrayOfAny) : firstElements(source, count, context, infer);
    return noted(listed, source, count, context);
}

/** an `any`, also beside other types */
function isDynamic(type: Type<any>): boolean
{
    return type.kind === 'union' ? type.members.some(member => isDynamic(member as Type<any>)) : type.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name);
}

/** `initializer`, whose first `count` elements (all for -1) an array pattern takes */
export function asDestructured(initializer: ExpressionLite, count: number, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite
{
    const type = context.getType(initializer);
    if (!seesReplacedIterators(context))
        return asIndexed(initializer, type, count, context, infer);
    if (type && isDynamic(type))
        return firstElements(initializer, count, context, infer);
    if (!isIterated(type, context))
        return asIndexed(initializer, type, count, context, infer);
    const listed = isJavaScriptModule(context) ? initializer : spreadAsArray(initializer, type, context, infer) ?? asIndexed(initializer, type, count, context, infer);
    return asIterated(listed, initializer, type, count, context, infer);
}

/** the `for..of` over `iterable`, which walks `source`: the loop asks before it starts (for-of-replaced.ts) */
export function asIteratedLoop(iterable: ExpressionLite, source: ExpressionLite, sourceType: Type<any> | undefined, context: TypeInferenceContext<any>): ExpressionLite
{
    return writtenIterationOf(iterable) || !isIterated(sourceType, context) ? iterable : noted(iterable, source, -1, context);
}

const arrayOfAny = { kind: 'typeRef', name: ArrayClassType.name, base: ArrayClassType, typeArgs: [anyType] } as Type<any>;

/** whether a value of this type is an array whose elements can be read as `any` where they are: none is a native object or a native integer, which only the type tells (array-kinds.ts) */
function speaksForItself(type: Type<any> | undefined, context: TypeInferenceContext<any>, depth: number = 0): boolean
{
    if (!type || depth > 4 || type.kind !== 'tuple' && arrayLayoutOf(type, context)?.raw !== false)
        return false;
    return elementsOf(type, context).every(element =>
        element.kind === 'primitive' || element.kind === 'literal' || element.kind === 'object' || element.kind === 'function' || isString(element) || speaksForItself(element, context, depth + 1));
}

function firstElements(source: ExpressionLite, count: number, context: TypeInferenceContext<any>, infer: InferNode): ExpressionLite
{
    const loc = (source as { loc?: unknown }).loc;
    const call = infer(replacedIterationCall('first', source, at(new ConstantExpression(count), loc), loc) as ExpressionLite);
    context.setType(call, arrayOfAny);
    return call;
}

/** what typed code reads the elements of an array of type `type` as */
function elementsOf(type: Type<any>, context: TypeInferenceContext<any>): Type<any>[]
{
    const present = type.kind === 'union' ? type.members.find(member => !isAbsent(member as Type<any>)) as Type<any> | undefined ?? type : type;
    if (present.kind === 'tuple')
        return present.elements.map(element => element.type as Type<any>);
    return [arrayLayoutOf(present, context)?.element ?? arrayElementOf(present) as Type<any> | undefined ?? anyType];
}

function noted(node: ExpressionLite, source: ExpressionLite, count: number, context: TypeInferenceContext<any>, type: Type<any> | undefined = context.getType(node)): ExpressionLite
{
    if (!type || !pathTo(node, source))
        return node;
    const elements = elementsOf(type, context);
    // (the kinds of the elements go to the runtime as one number)
    if (!elements.length || elements.length > 10)
        return node;
    const iteration: WrittenIteration = { source, count, elements };
    const read = Object.assign(at(new AsExpression(node, type), (node as { loc?: unknown }).loc), { writtenIteration: iteration }) as unknown as ExpressionLite;
    context.setType(read, type);
    return read;
}

const at = <T extends object>(node: T, loc: unknown): T => Object.assign(node, { loc });

/** `node`, an `any` that is only worked out once the program changed a method of a built-in prototype, `undefined` before */
export function onceChanged(node: ExpressionLite, loc: unknown): ExpressionLite
{
    return Object.assign(at(new AsExpression(node, anyType), loc), { onceChanged: true }) as unknown as ExpressionLite;
}

/** the element `walk` is at, as code that declares it `type` reads it: an error when it does not fit */
export function walkedElement(walk: ExpressionLite, type: Type<any>, loc: unknown): ExpressionLite
{
    return Object.assign(at(new AsExpression(iterationCall('element', walk, loc) as ExpressionLite, type), loc), { walkedElement: walk }) as unknown as ExpressionLite;
}
