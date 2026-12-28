import type { CompilationOptions } from '../../types.js';
import { parseTemplate } from '../../llvm/generator-lowering.js';
import { templateOf } from '../../runtime-classes.js';
import { compilerCall } from './written-calls.js';
import { booleanType, CollectionIteratorClassType, MapClassType, ptr, SetClassType, type ClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';

type Node = Record<string, any>;

const parameter = (name: string): Type<any> => ({ kind: 'typeParam', name }) as Type<any>;

type Results = [name: string, returnType: Type<any>][];

/**
 * The methods of the runtime classes (collections.tsn, collection-iterator.tsn) that walk them, which only the loops written here call.
 * (In pairs: `Object.entries` does not list a name starting with `__`, which the runtime keeps for itself.)
 */
function declareSteps(type: ClassType<any>, results: Results, takesWalk: boolean): void
{
    const properties = (type.instanceType as unknown as { properties: Map<PropertyKey, unknown> }).properties;
    const parameters = takesWalk ? [{ name: 'walk', type: ptr, optional: false, rest: false }] : [];
    for (const [name, returnType] of results)
        properties.set(name, { optional: false, readonly: true, type: { kind: 'function', parameters, returnType } });
}

function declareWalk(type: ClassType<any>, elements: Results): void
{
    declareSteps(type, [['__walk', ptr as Type<any>]], false);
    declareSteps(type, [['__advance', booleanType], ...elements], true);
}

declareWalk(MapClassType, [
    ['__keyAt', parameter('K')], ['__valueAt', parameter('V')],
    ['__entryAt', { kind: 'tuple', elements: [{ type: parameter('K') }, { type: parameter('V') }] } as Type<any>],
]);
declareWalk(SetClassType, [['__valueAt', parameter('T')]]);
// (an iterator is its own walk)
declareSteps(CollectionIteratorClassType, [['__advance', booleanType], ['__current', parameter('T')]], false);

/** the method that gives the element of each kind of loop, by the class and the method the loop is over ('' for the collection itself) */
const elementMethods: Record<string, Record<string, string>> = {
    Map: { '': '__entryAt', entries: '__entryAt', keys: '__keyAt', values: '__valueAt' },
    Set: { '': '__valueAt', keys: '__valueAt', values: '__valueAt' },
    CollectionIterator: { '': '__current' },
};

function collectionOf(type: Type<any> | undefined): string
{
    if (type?.kind === 'union')
    {
        const present = type.members.filter(member => member.kind !== 'primitive');
        return present.length === 1 ? collectionOf(present[0]) : '';
    }
    return templateOf(type?.kind === 'class' ? type.name : type?.kind === 'typeRef' ? type.base?.kind === 'class' ? type.base.name : type.name ?? '' : '');
}

/**
 * `for (const x of map)`, and over `map.keys()`, `values()` or `entries()`, also of a `Set`, or an iterator of one: becomes, in place, a loop that asks the collection
 * for one element at a time, and so sees what the body adds and removes. `walkedMethod` is then the method it was written with. False when `statement` is another loop.
 */
export function walkCollection(statement: Node, typeOf: (node: any) => Type<any> | undefined, options: CompilationOptions<any>): boolean
{
    const iterable = statement['iterable'] as Node;
    let source = iterable, method = '';
    // (the call first: its result is an iterator, which the loop does not need)
    if (iterable['type'] === 'call' && iterable['source'] && !iterable['arguments']?.length && !iterable['optional'])
    {
        const called = String(iterable['method']?.value ?? iterable['method']?.name ?? '');
        if (called && elementMethods[collectionOf(typeOf(iterable['source']))]?.[called])
        {
            source = iterable['source'];
            method = called;
        }
    }
    const element = elementMethods[collectionOf(typeOf(source))]?.[method];
    if (!element || typeof statement['variable'] !== 'string')
        return false;
    const name = statement['variable'] as string;
    const [walk, given] = element === '__current' ? ['', ''] : ['const __walk = __source.__walk();', '__walk'];
    const [block] = parseTemplate(options, `{ const __source = __E; ${walk} while (__source.__advance(${given})) { let ${name} = __source.${element}(${given}); { } } }`);
    const statements = block!['statements'] as Node[], declared = statements[0], loop = statements.at(-1);
    for (const call of [...statements.slice(1, -1).map(made => made['initializer']), loop!['condition'], (loop!['body'] as Node)['statements'][0]['initializer']])
        compilerCall(call as object);
    declared!['initializer'] = source;
    (loop!['body'] as Node)['statements'][1] = statement['body'];
    if (statement['label'])
        loop!['label'] = statement['label'];
    for (const key of ['loopType', 'variable', 'iterable', 'body', 'label'])
        delete statement[key];
    Object.assign(statement, block, { loc: statement['loc'], walkedMethod: method });
    return true;
}
