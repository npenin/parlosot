import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Type } from './_types.js';

/** What JavaScript iterates over where `node` stands, noted on what inference made of it: the program may have put another `[Symbol.iterator]` in the prototype of `source` */
export interface WrittenIteration
{
    /** what is iterated: part of the node, evaluated once */
    source: ExpressionLite;
    /** how many elements are taken, -1 for all */
    count: number;
    /** what the typed code reads the elements as: one type for all, or that of each (a tuple) */
    elements: Type<any>[];
}

export function writtenIterationOf(node: unknown): WrittenIteration | undefined
{
    return (node as { writtenIteration?: WrittenIteration }).writtenIteration;
}

/** the walk of an iterator the program wrote, when `node` stands for the element it is at, read as the type of the node */
export function walkedElementOf(node: unknown): ExpressionLite | undefined
{
    return (node as { walkedElement?: ExpressionLite }).walkedElement;
}

/** whether `node` is only worked out once the program changed a method of a built-in prototype, and `undefined` before */
export function isOnceChanged(node: unknown): boolean
{
    return !!(node as { onceChanged?: boolean }).onceChanged;
}

/** whether `node` is a cast that carries one of these notes */
export function isIterationNote(node: unknown): boolean
{
    return !!writtenIterationOf(node) || !!walkedElementOf(node) || isOnceChanged(node);
}

/** the way from `node` to `part`, which evaluating it evaluates; `undefined` when it is no part of it */
export function pathTo(node: unknown, part: ExpressionLite, depth: number = 0): string[] | undefined
{
    if (node === part)
        return [];
    if (typeof node !== 'object' || node === null || depth > 5)
        return undefined;
    const keys = Array.isArray(node) ? Object.keys(node) : ['source', 'left', 'arguments'];
    for (const key of keys)
    {
        const path = pathTo((node as Record<string, unknown>)[key], part, depth + 1);
        if (path)
            return [key, ...path];
    }
    return undefined;
}

/** what is at the end of `path` from `node` */
export function partAt(node: ExpressionLite, path: string[]): ExpressionLite | undefined
{
    let part: unknown = node;
    for (const key of path)
        part = (part as Record<string, unknown> | undefined)?.[key];
    return part as ExpressionLite | undefined;
}
