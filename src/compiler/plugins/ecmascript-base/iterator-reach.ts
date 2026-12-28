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
    readonly arguments?: unknown;
    readonly computed?: unknown;
    readonly init?: unknown;
    readonly statementKind?: unknown;
    readonly methods?: unknown;
    readonly extends?: unknown;
}

/** what a module does, as bits: one module may reach what another one changes */
const replaces = 1, computesName = 2, namesSymbol = 4, holdsSymbol = 8, holdsConstructor = 16, reachesIterator = 32, namesStep = 64;

const keys = 'Symbol';
const iterator = 'iterator';
/** the name the parser gives to the method `[Symbol.iterator]` of a class or a literal */
const ownIterator = '__iterator';
const maker = 'constructor';
const step = 'next';
/** what gives the key of the iterator, or every key that is no text, or other prototypes */
const replacing = [iterator, ownIterator, 'getOwnPropertySymbols', 'getOwnPropertyDescriptors', 'ownKeys', 'setPrototypeOf', '__proto__', 'globalThis', 'eval', 'Function', 'Proxy'];
/** what gives the prototype of an iterator, which has the method `next` */
const iterators = ['getPrototypeOf', 'Iterator'];
/** functions that read or write a member whose name is an argument: the name is the second one of those that `Object` has */
const namingArgument = ['defineProperty', 'getOwnPropertyDescriptor'];
const naming = [...namingArgument, 'Reflect', 'fromEntries', 'groupBy', '__defineGetter__', '__defineSetter__', '__lookupGetter__'];
const comparisons = ['===', '!==', '==', '!='];

/**
 * What a module does that can lead to another iterator for a built-in value. The key it is kept under, `Symbol.iterator`, has to be named, found among the keys of
 * something, or read from `Symbol` by a name worked out when the program runs; its steps are those of a prototype an iterator has. Only names are looked at, wherever
 * they are written: any doubt counts. Two uses of the key do not: the method a class without a base gives its own values, which nothing copies, and `x[Symbol.iterator]`
 * where it is called or only read. (What this counts on, and a later step may change: replaced-iterator-reach.test.ts)
 */
export function iteratorUse(program: Program): number
{
    // (a file of the runtime hands out none of this)
    if (isRuntimeSource(((program.statements[0] as { loc?: { start?: { source?: string | undefined } } } | undefined)?.loc?.start?.source) ?? ''))
        return 0;
    const seen = new Set<object>();
    let found = 0;
    const scanText = (text: string): void =>
    {
        if (replacing.includes(text))
            found |= replaces;
        else if (iterators.includes(text))
            found |= reachesIterator;
        else if (naming.includes(text))
            found |= computesName;
        else if (text === step)
            found |= namesStep;
        else if (text === keys)
            found |= namesSymbol | holdsSymbol;
        else if (text === maker)
            found |= holdsConstructor;
    };
    /** `kept`: whether what the node gives may be used for anything. `read`: the node is no target of a write */
    const scan = (value: unknown, kept: boolean, read: boolean): void =>
    {
        if (typeof value === 'string')
        {
            scanText(value);
            return;
        }
        if (typeof value !== 'object' || value === null || seen.has(value))
            return;
        seen.add(value);
        if (Array.isArray(value))
        {
            const items: any = value;
            for (let i = 0; i < items.length; i++)
                scan(items[i], true, read);
            return;
        }
        if (value instanceof Map || value instanceof Set || value instanceof RegExp)
            return;
        const node = value as Node;
        const isRead = node.type === ExpressionType.MemberExpression;
        const isCall = node.type === ExpressionType.CallExpression;
        const named = isRead ? node.member : isCall && node.source ? node.method : undefined;
        const constant = constantOf(named);
        const asksIterator = isIteratorKey(named) && (isCall || read);
        if (asksIterator)
        {
            found |= namesSymbol;
            seen.add(named as object);
        }
        else if (named && constant === undefined)
            found |= computesName;
        if (node.computed)
            found |= computesName;
        if (!kept && isRead && constant === maker)
        {
            scan(node.source, true, false);
            return;
        }
        // `Object.defineProperty(o, 'x', ..)`: a name that is written
        const isWritten = isCall && namingArgument.includes(String(constant)) && constantOf((node.arguments as unknown[])[1]) !== undefined;
        // what is only asked for something of a fixed name, called or compared is not kept
        const fixed = typeof constant === 'string' && constant !== 'prototype';
        const compared = comparisons.includes(String(node.operator));
        const isAsked = compared || node.operator === 'typeof';
        for (const [key, child] of Object.entries(value))
        {
            if (key === 'loc' || key === 'name' && child === maker && !!node.parameters || key === 'method' && isWritten)
                continue;
            if (key === 'methods' && node.statementKind === 'class-declaration' && !node.extends)
                scanMethods(child as Node[]);
            else if (key === 'init' && Array.isArray(child))
                scanEntries(child as Node[]);
            else if ((key === 'source' && fixed || key === 'method' && !node.source) && isSymbol(child))
                found |= namesSymbol;
            else
                scan(child, !(key === 'source' && fixed || compared), isAsked || key === 'initializer' || key === 'arguments');
        }
    };
    /** the methods of a class that has no base: its own values have the iterator, and a built-in is none of them */
    const scanMethods = (methods: Node[]): void =>
    {
        for (const method of methods)
            for (const [key, child] of Object.entries(method))
                if (key !== 'loc' && !(key === 'name' && (child === ownIterator || child === maker)))
                    scan(child, true, false);
    };
    /** the entries of a literal, which the parser writes as members: a name that is no constant is the name as it is written, unless it is computed */
    const scanEntries = (entries: Node[]): void =>
    {
        for (const entry of entries)
        {
            if (entry.computed)
                found |= computesName;
            scan(entry.member, true, false);
            scan(entry.source, true, false);
        }
    };
    scan(program.statements, true, false);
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

/** `Symbol.iterator` */
function isIteratorKey(value: unknown): boolean
{
    const node = value as Node | undefined;
    return node?.type === ExpressionType.MemberExpression && isSymbol(node.source) && constantOf(node.member) === iterator;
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
