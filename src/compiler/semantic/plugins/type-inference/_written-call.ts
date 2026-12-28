import type { ExpressionLite } from '../../../../parser/expressions/expression.js';

/** A method call as the program wrote it, noted on the node inference made of it */
export interface WrittenCall
{
    method: string;
    /**
     * Where its receiver and its arguments are in that node. `direct`: its source and its arguments. `kept`: its source, and `arguments` below.
     * `held`: its source, and the arguments of the call `holder`, which is in it.
     * `listed`: its first argument and those after it. `pattern`: its first argument; its source, then its other arguments (`re.replace(s, x)` for `s.replace(re, x)`).
     */
    order: 'direct' | 'kept' | 'held' | 'listed' | 'pattern';
    arguments?: ExpressionLite[];
    holder?: { arguments: readonly unknown[] };
    /** nothing reads what the call gives: anything will do */
    unread?: boolean;
    /** the call gives what the program's function gives, whatever its type: an `any` */
    anyResult?: boolean;
    /** the call is `String(x)` or a part of a template: once a method was replaced, the text is the one the value itself gives */
    asText?: boolean;
    /** the table of the class has the program's function when nothing reads the result: such a call needs no test */
    throughTable?: 'always' | 'unread' | undefined;
}

/** the receiver, then the arguments, of the call written where `node` is */
export function writtenParts(node: { source?: unknown; arguments: readonly unknown[] }, written: WrittenCall): unknown[]
{
    if (written.order === 'direct')
        return [node.source, ...node.arguments];
    if (written.order === 'kept')
        return [node.source, ...(written.arguments ?? [])];
    if (written.order === 'held')
        return [node.source, ...(written.holder?.arguments ?? [])];
    if (written.order === 'listed')
        return [...node.arguments];
    return [node.arguments[0], node.source, ...node.arguments.slice(1)];
}

export function writtenCallOf(node: unknown): WrittenCall | undefined
{
    return (node as { writtenCall?: WrittenCall }).writtenCall;
}

/** `node` is a statement of its own */
export function noteUnread(node: unknown): void
{
    const written = writtenCallOf((node as { readsResult?: boolean }).readsResult ? (node as { left?: unknown }).left : node);
    if (written)
        written.unread = true;
}
