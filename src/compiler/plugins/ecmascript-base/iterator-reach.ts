import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import { isRuntimeSource } from '../../../shared/source-root.js';
import type { Program } from '../../../parser/statements/index.js';

/** the fields of the nodes this file looks at */
interface Node
{
    readonly type?: unknown;
    readonly name?: unknown;
    readonly value?: unknown;
    readonly operator?: unknown;
    readonly source?: unknown;
    readonly member?: unknown;
    readonly method?: unknown;
    readonly parameters?: unknown;
}

/** what a module does, as bits: one module may reach what another one changes */
const replaces = 1, computesName = 2, namesSymbol = 4, holdsSymbol = 8, holdsConstructor = 16, reachesIterator = 32, namesStep = 64;

const keys = 'Symbol';
const maker = 'constructor';
const step = 'next';
/** what gives the key of the iterator, or every key that is no text, or other prototypes */
const replacing = ['iterator', '__iterator', 'getOwnPropertySymbols', 'getOwnPropertyDescriptors', 'ownKeys', 'setPrototypeOf', '__proto__', 'globalThis', 'eval', 'Function'];
/** what gives the prototype of an iterator, which has the method `next` */
const iterators = ['getPrototypeOf', 'Iterator'];
const comparisons = ['===', '!==', '==', '!='];

/**
 * What a module does that can lead to another iterator for a built-in value. The key it is kept under, `Symbol.iterator`, has to be named, found among the keys of
 * something, or read from `Symbol` by a name worked out when the program runs; its steps are those of a prototype an iterator has. Only names are looked at, wherever they are
 * written: any doubt counts. (A name worked out when the program runs does not lead to `Symbol`, `Object` or a constructor: replaced-iterator-reach.test.ts)
 */
export function iteratorUse(program: Program): number
{
    // (a file of the runtime hands out none of this)
    if (isRuntimeSource(((program.statements[0] as { loc?: { start?: { source?: string | undefined } } } | undefined)?.loc?.start?.source) ?? ''))
        return 0;
    const seen = new Set<object>();
    let found = 0;
    /** `kept`: whether what the node gives may be used for anything */
    const scan = (value: unknown, kept: boolean): void =>
    {
        if (typeof value === 'string')
        {
            const text: string = value;
            if (replacing.includes(text))
                found |= replaces;
            else if (iterators.includes(text))
                found |= reachesIterator;
            else if (text === step)
                found |= namesStep;
            else if (text === keys)
                found |= namesSymbol | holdsSymbol;
            else if (text === maker)
                found |= holdsConstructor;
            return;
        }
        if (typeof value !== 'object' || value === null || seen.has(value))
            return;
        seen.add(value);
        if (Array.isArray(value))
        {
            const items: any = value;
            for (let i = 0; i < items.length; i++)
                scan(items[i], true);
            return;
        }
        if (value instanceof Map || value instanceof Set || value instanceof RegExp)
            return;
        const node = value as Node;
        const isRead = node.type === ExpressionType.MemberExpression;
        const isCall = node.type === ExpressionType.CallExpression;
        const named = isRead ? node.member : isCall ? node.method : undefined;
        const constant = constantOf(named);
        if ((isRead || isCall && !!node.source) && constant === undefined)
            found |= computesName;
        if (!kept && isRead && constant === maker)
        {
            scan(node.source, true);
            return;
        }
        // what is only asked for something of a fixed name, called or compared is not kept
        const fixed = typeof constant === 'string' && constant !== 'prototype';
        const compared = comparisons.includes(String(node.operator));
        for (const [key, child] of Object.entries(value))
        {
            if (key === 'loc')
                continue;
            if (key === 'name' && child === maker && !!node.parameters)
                continue;
            const passing = key === 'source' && fixed || key === 'method' && !node.source;
            if (passing && isSymbol(child))
                found |= namesSymbol;
            else
                scan(child, !(key === 'source' && fixed || compared));
        }
    };
    scan(program.statements, true);
    return found;
}

/** whether a program whose modules do all of `uses` may iterate a built-in value with something of its own */
export function mayReplaceIterator(uses: number): boolean
{
    const has = (use: number): boolean => (uses & use) !== 0;
    if (has(replaces))
        return true;
    if (has(computesName) && (has(holdsSymbol) || has(namesSymbol) && has(holdsConstructor)))
        return true;
    return (has(reachesIterator) || has(holdsConstructor)) && (has(namesStep) || has(computesName));
}

function constantOf(value: unknown): unknown
{
    const node = value as Node | undefined;
    return node?.type === ExpressionType.ConstantExpression ? node.value : undefined;
}

function isSymbol(value: unknown): boolean
{
    const node = value as Node | undefined;
    return node?.type === ExpressionType.ParameterExpression && node.name === keys;
}
