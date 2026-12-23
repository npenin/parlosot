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

export function fork(state: State | undefined): State | undefined
{
    return state && { moved: new Map(state.moved), loans: new Map(state.loans) };
}

/** what is known where two paths meet */
export function join(left: State | undefined, right: State | undefined): State | undefined
{
    if (!left || !right)
        return left ?? right;
    const result = fork(left)!;
    for (const [name, moved] of right.moved)
        result.moved.set(name, result.moved.get(name) ?? moved);
    for (const [name, loan] of right.loans)
    {
        const other = result.loans.get(name);
        if (!other)
        {
            result.loans.set(name, loan);
            continue;
        }
        const conflicting = other.dead || !loan.dead ? other : loan;
        result.loans.set(name, { ...conflicting, owners: union([other.owners, loan.owners]), parents: union([other.parents, loan.parents]), exclusive: other.exclusive });
    }
    return result;
}

/** whether two turns of a loop know the same */
export function sameState(left: State | undefined, right: State | undefined): boolean
{
    // joins only add moves, owners and invalidations
    const summary = (state: State | undefined) => state && [
        ...[...state.moved].filter(([, moved]) => moved).map(([name]) => name).sort(),
        ...[...state.loans].map(([name, loan]) => `${name}:${[...loan.owners].sort()}:${sortedNames(loan.parents)}:${!!loan.dead}`).sort(),
    ].join();
    return summary(left) === summary(right);
}

function sortedNames(names: Set<string> | undefined): string[]
{
    const sorted: string[] = [];
    if (names)
        for (const name of names)
            sorted.push(name);
    sorted.sort();
    return sorted;
}
