/** What is known at the point of the function being looked at: the only place where it changes. */
import { isIdentifier, rootOf, type Node } from '../ast.js';
import { positionOf, unmarked } from './messages.js';
import type { Access, Loan, Move, State } from './state.js';

export class CurrentState
{
    /** `undefined`: the current point is unreachable */
    private state: State | undefined = { moved: new Map(), loans: new Map() };
    private temporaries = 0;

    /** the state itself, for what combines the states of several paths; `undefined` when the point is unreachable */
    save(): State | undefined
    {
        return this.state;
    }

    restore(state: State | undefined): void
    {
        this.state = state;
    }

    /** the move that may have emptied a local */
    moved(name: string): Move | undefined
    {
        return this.state?.moved.get(name);
    }

    markMoved(name: string, move: Move): void
    {
        this.state?.moved.set(name, move);
    }

    markPresent(name: string): void
    {
        this.state?.moved.set(name, undefined);
    }

    loan(name: string): Loan | undefined
    {
        return this.state?.loans.get(name);
    }

    /** `name` now holds `loan`: what was borrowed through its previous reference is no longer related to it */
    setLoan(name: string, loan: Loan): void
    {
        const without = (parents: Set<string>) => new Set([...parents].filter(parent => parent !== name));
        for (const [other, current] of this.state?.loans ?? [])
            if (current.parents?.has(name))
                this.state!.loans.set(other, { ...current, parents: without(current.parents) });
        this.state?.loans.set(name, loan.parents ? { ...loan, parents: without(loan.parents) } : loan);
    }

    /** a borrow no local holds; the result names it */
    hold(loan: Loan): string
    {
        const temporary = `#${this.temporaries++}`;
        this.state?.loans.set(temporary, loan);
        return temporary;
    }

    /** the reference is gone: nothing can use it any more */
    forget(name: string): void
    {
        this.state?.loans.delete(name);
    }

    /** a reference and those it was borrowed through */
    lineage(name: string): Set<string>
    {
        const names = new Set<string>([name]);
        const loan = this.state?.loans.get(name);
        if (loan && loan.parents)
        {
            const parents: Set<string> = loan.parents;
            for (const parent of parents)
                names.add(parent);
        }
        return names;
    }

    /** invalidates the references that cannot live through this use of `owner` */
    access(owner: string, what: Access, node: Node | undefined, except?: Set<string>): void
    {
        for (const [name, loan] of this.state?.loans ?? [])
            if (!except?.has(name) && !loan.dead && loan.owners.has(owner) && (what !== 'read' || loan.exclusive))
            {
                const root = node && rootOf(node);
                const through = isIdentifier(root) && root!['name'] !== unmarked(owner) ? root!['name'] as string : undefined;
                this.state!.loans.set(name, { ...loan, dead: { owner, what, at: positionOf(node), through } });
            }
    }
}
