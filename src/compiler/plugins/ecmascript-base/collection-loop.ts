import type { CompilationOptions } from '../../types.js';
import { parseTemplate } from '../../llvm/generator-lowering.js';
import { templateOf } from '../../runtime-classes.js';
import { compilerCall } from './written-calls.js';
import { booleanType, MapClassType, ptr, SetClassType, type ClassType, type Type } from '../../semantic/plugins/type-inference/_types.js';

type Node = Record<string, any>;

const parameter = (name: string): Type<any> => ({ kind: 'typeParam', name }) as Type<any>;

/** the methods of the runtime classes (collections.tsn) that walk them, which only the loops written here call */
function declareWalk(type: ClassType<any>, elements: Record<string, Type<any>>): void
{
    const properties = (type.instanceType as unknown as { properties: Map<PropertyKey, unknown> }).properties;
    const declare = (name: string, takesWalk: boolean, returnType: Type<any>): void =>
    {
        properties.set(name, { optional: false, readonly: true, type: { kind: 'function', parameters: takesWalk ? [{ name: 'walk', type: ptr, optional: false, rest: false }] : [], returnType } });
    };
    declare('__walk', false, ptr as Type<any>);
    declare('__advance', true, booleanType);
    for (const [name, element] of Object.entries(elements))
        declare(name, true, element);
}

declareWalk(MapClassType, {
    __keyAt: parameter('K'), __valueAt: parameter('V'),
    __entryAt: { kind: 'tuple', elements: [{ type: parameter('K') }, { type: parameter('V') }] } as Type<any>,
});
declareWalk(SetClassType, { __valueAt: parameter('T') });

/** the method that gives the element of each kind of loop, by the class and the method the loop is over ('' for the collection itself) */
const elementMethods: Record<string, Record<string, string>> = {
    Map: { '': '__entryAt', entries: '__entryAt', keys: '__keyAt', values: '__valueAt' },
    Set: { '': '__valueAt', keys: '__valueAt', values: '__valueAt' },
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
 * `for (const x of map)`, and over `map.keys()`, `values()` or `entries()`, also of a `Set`: becomes, in place, a loop that asks the collection
 * for one element at a time, and so sees what the body adds and removes. `walkedMethod` is then the method it was written with. False when `statement` is another loop.
 */
export function walkCollection(statement: Node, typeOf: (node: any) => Type<any> | undefined, options: CompilationOptions<any>): boolean
{
    const iterable = statement['iterable'] as Node;
    let source = iterable, method = '';
    if (!(collectionOf(typeOf(iterable)) in elementMethods))
    {
        if (iterable['type'] !== 'call' || !iterable['source'] || iterable['arguments']?.length || iterable['optional'])
            return false;
        source = iterable['source'];
        method = String(iterable['method']?.value ?? iterable['method']?.name ?? '');
    }
    const element = elementMethods[collectionOf(typeOf(source))]?.[method];
    if (!element || typeof statement['variable'] !== 'string')
        return false;
    const name = statement['variable'] as string;
    const [block] = parseTemplate(options, `{ const __source = __E; const __walk = __source.__walk(); while (__source.__advance(__walk)) { let ${name} = __source.${element}(__walk); { } } }`);
    const [declared, walk, loop] = block!['statements'] as Node[];
    for (const call of [walk!['initializer'], loop!['condition'], (loop!['body'] as Node)['statements'][0]['initializer']])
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
