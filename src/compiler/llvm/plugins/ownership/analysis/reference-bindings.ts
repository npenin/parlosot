/** Gives a reference to a local, where it is declared or assigned. */
import { isIdentifier, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import { positionOf } from './messages.js';
import type { Places } from './places.js';
import type { Uses } from './uses.js';

export class ReferenceBindings
{
    constructor(private readonly places: Places, private readonly locals: Locals, private readonly current: CurrentState,
        private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    /** `let r = ...` or `r = ...` where the value is a reference; `false` when it is not one */
    bind(name: string, node: Node, value: Node | undefined): boolean
    {
        if (!this.places.isReference(value))
            return false;
        const loan = this.evaluation.borrowOf(value!);
        if (!loan)
            return true;
        // an exclusive reference is not duplicated: handing it on by name empties the one it came from
        if (isIdentifier(value) && loan.exclusive)
            this.current.markMoved(loan.from!, { how: `handed on to '${name}' (an exclusive borrow is not duplicated)`, at: positionOf(value) });

        const existing = this.locals.get(name);
        if (existing && !existing.ref)
        {
            this.diagnostics.error(node, `'${name}' owns its value: it cannot hold a borrow`);
            return true;
        }
        const local = existing ?? this.locals.declare(name, loan.className);
        if (!local)
        {
            // an untracked alias
            this.uses.keep(node, loan.owners);
            return true;
        }
        local.ref = true;
        this.current.markPresent(name);
        this.current.setLoan(name, { owners: loan.owners, exclusive: loan.exclusive, parents: loan.parents, via: loan.via, at: positionOf(value) });
        return true;
    }
}
