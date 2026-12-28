import { iterationCall } from '../plugins/ecmascript-base/any-iteration-type.js';
import { walkedElement } from '../plugins/ecmascript-base/written-iteration.js';
import { writtenIterationOf } from '../semantic/plugins/type-inference/_written-iteration.js';
import { anyType, ArrayClassType, nullType, numberType, undefinedType, unknownType, type Type } from '../semantic/plugins/type-inference/_types.js';

type Node = Record<string, any>;

/** what a `for..of` cut into states does before the loop, to get to the next element (or to the state `after`), and after its body */
export interface ForOfSteps
{
    /** the locals the walk needs from one state to the next */
    hoisted: { name: string; type: unknown }[];
    begin: Node[];
    test: Node[];
    increment: Node[];
}

/** whether only the value says how it is walked: an `any`, or one of several types */
function isDynamic(type: Type<any> | undefined): boolean
{
    if (type?.kind === 'union')
        return type.members.filter(member => !(member.kind === 'primitive' && (member.name === undefinedType.name || member.name === nullType.name))).length > 1;
    return type?.kind === 'primitive' && (type.name === anyType.name || type.name === unknownType.name);
}

/** the steps of the loop `node`, the `id`th of its function; `write` parses a statement in which `__E` stands for an expression */
export function forOfSteps(node: Node, iterableType: Type<any> | undefined, id: number, after: number, write: (text: string, expression?: unknown) => Node): ForOfSteps
{
    const iterable = node['iterable'], name = node['variable'] as string;
    const source = `__source${id}`, index = `__index${id}`;
    const leave = `{ __state = ${after}; continue __dispatch; }`;
    const iterator = iterableType?.kind === 'class' && iterableType.native === false && iterableType.name !== ArrayClassType.name && 'properties' in iterableType.instanceType
        ? iterableType.instanceType.properties.get('__iterator')?.type as { returnType?: unknown } | undefined : undefined;
    if (iterator)
        return {
            hoisted: [{ name: source, type: iterator.returnType ?? iterableType }],
            begin: [write(`${source} = __E.__iterator();`, iterable)],
            test: [write(`const __result${id} = ${source}.next();`), write(`if (__result${id}.done) ${leave}`), write(`${name} = __result${id}.value;`)],
            increment: [],
        };
    if (isDynamic(iterableType))
    {
        const step = (method: 'advance' | 'element') => iterationCall(method, write(`${source};`)['expression'], node['loc']);
        return {
            hoisted: [{ name: source, type: anyType }],
            begin: [write(`${source} = __E;`, iterationCall('begin', iterable, node['loc']))],
            test: [write(`if (!__E) ${leave}`, step('advance')), write(`${name} = __E;`, step('element'))],
            increment: [],
        };
    }
    // (the program may have put another iterator in the prototype: what is iterated is walked, each element read as the loop was compiled for)
    const iteration = writtenIterationOf(iterable);
    if (iteration)
    {
        const walk = () => write(`${source};`)['expression'];
        return {
            hoisted: [{ name: source, type: anyType }],
            begin: [write(`${source} = __E;`, iterationCall('begin', iteration.source, node['loc']))],
            test: [write(`if (!__E) ${leave}`, iterationCall('advance', walk(), node['loc'])), write(`${name} = __E;`, walkedElement(walk(), node['elementType'], node['loc']))],
            increment: [],
        };
    }
    return {
        hoisted: [{ name: source, type: iterableType }, { name: index, type: numberType }],
        begin: [write(`${source} = __E;`, iterable), write(`${index} = 0;`)],
        test: [write(`if (${index} >= ${source}.length) ${leave}`), write(`${name} = ${source}[${index}];`)],
        increment: [write(`${index} = ${index} + 1;`)],
    };
}
