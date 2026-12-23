/** What is known of the locals of a function at one point of it: which were moved out, and what each reference borrows. */
import type { SourcePosition } from '../../../../../parser/types.js';

/**
 * What a reference points into: names of locals, or `@name` for what the `borrow` parameter `name` was given.
 * `dead` records the first conflicting use of an owner: using the reference afterwards is an error.
 */
export type Loan = {
    owners: Set<string>,
    exclusive: boolean,
    /** the references this one was borrowed through: using it does not end them */
    parents?: Set<string> | undefined,
    /** for diagnostics: where the borrow was made, and the reference it was taken from */
    at?: SourcePosition | undefined,
    via?: string | undefined,
    dead?: Conflict | undefined
};

/** the use of `owner` that ended a reference; `through`: the other reference it was made with */
export type Conflict = { owner: string, what: Access, at?: SourcePosition | undefined, through?: string | undefined };

/** where and how a value left its local */
export type Move = { how: string, at?: SourcePosition | undefined };

export type State = {
    /** per local: a move on some path, absent while the value is surely there */
    moved: Map<string, Move | undefined>;
    /** per reference (a local, or `#n` for an argument of the call being evaluated) */
    loans: Map<string, Loan>;
};

/** how an owner is used, as far as references to it care: only an exclusive one minds a `read` */
export type Access = 'read' | 'changed' | 'moved' | 'dropped' | 'borrowed again' | 'released at the end of its scope';

export function union(values: (Set<string> | undefined)[]): Set<string>
{
    const all = new Set<string>();
    for (const value of values)
        if (value)
            for (const item of value as Set<string>)
                all.add(item);
    return all;
}

export function sortedNames(names: Set<string> | undefined): string[]
{
    const sorted: string[] = [];
    if (names)
        for (const name of names)
            sorted.push(name);
    sorted.sort();
    return sorted;
}
