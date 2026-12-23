/** Borrows what a place names. */
import { rootOf, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation, Reference } from './evaluation.js';
import type { Locals } from './locals.js';
import type { BorrowField, Places } from './places.js';
import type { Uses } from './uses.js';

export class Lending
{
    constructor(private readonly places: Places, private readonly locals: Locals, private readonly current: CurrentState,
        private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    /**
     * Borrows what a place names. `reserve`: other readers are not ended yet, as for a receiver while the arguments are
     * evaluated. `refusal` replaces the message when only a readonly borrow of the place is at hand.
     */
    lend(node: Node, exclusive: boolean, reserve: boolean = false, refusal?: string): Reference | undefined
    {
        const field = this.places.borrowField(node);
        if (field || node['type'] === 'call')
        {
            const reference = field ? this.readField(node, field) : this.evaluation.call(node);
            if (reference && exclusive && !reference.exclusive)
            {
                this.uses.needsExclusive(reference.owners);
                this.diagnostics.error(node, refusal ?? 'Cannot borrow exclusively through a readonly borrow');
            }
            return reference && { ...reference, exclusive };
        }
        if (node['type'] === 'member')
        {
            const base = this.lend(node['source'], exclusive, reserve, refusal);
            return base && { ...base, className: this.places.placeClass(node)! };
        }
        const local = this.locals.of(node)!;
        const name = node['name'];
        const current = this.current.loan(name);
        this.uses.check(node);
        if (local.ref && exclusive && !current?.exclusive)
        {
            this.uses.needsExclusive(current?.owners);
            this.diagnostics.error(node, (refusal ?? `Cannot borrow '${name}' exclusively: it is a readonly borrow`) + this.uses.describe(name));
        }
        const owners = new Set(local.ref ? current?.owners : [name]);
        const parents = this.current.lineage(name);
        for (const owner of owners)
            this.current.access(owner, exclusive && !reserve ? 'borrowed again' : 'read', node, parents);
        // a reference to a value holding borrows needs what it borrows too
        return { owners: this.uses.closure(owners), exclusive, className: local.className, parents, ...(local.ref ? { from: name, via: name } : {}) };
    }

    /** the reference held by a borrow field, as read through its holder */
    readField(node: Node, field: BorrowField): Reference
    {
        const root = rootOf(node);
        this.uses.touch(root, 'read');
        const holder = root['name'];
        const own = this.current.loan(holder)?.owners ?? [];
        // through a reference, the value referred to; through the value itself, what it borrows
        const owners = this.uses.closure(field.local.ref ? own : [holder, ...own]);
        if (!field.local.ref)
            owners.delete(holder);
        const exclusive = field.exclusive && (!field.local.ref || !!this.current.loan(holder)?.exclusive);
        // only one exclusive reference taken from the field at a time
        if (exclusive)
            for (const owner of owners)
                this.current.access(owner, 'borrowed again', node, this.current.lineage(holder));
        return { owners, exclusive, className: field.className, parents: this.current.lineage(holder) };
    }
}
