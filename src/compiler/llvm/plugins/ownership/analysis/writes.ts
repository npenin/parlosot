/** Checks that a place an assignment writes to can be changed. */
import { rootOf, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Places } from './places.js';
import type { Uses } from './uses.js';

export class Writes
{
    constructor(private readonly places: Places, private readonly locals: Locals, private readonly current: CurrentState,
        private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    write(target: Node | undefined): void
    {
        // `a.x = v` writes through `a`, which must still be there
        const root = target?.['type'] === 'member' ? rootOf(target) : undefined;
        const written = root && this.locals.of(root);
        if (root && this.places.returnsBorrow(root))
        {
            const name = this.places.calleeOf(root)!.fn['name'];
            if (this.evaluation.call(root)?.exclusive === false)
                this.diagnostics.error(root, `Cannot write through the readonly borrow returned by '${name}'`);
            return;
        }
        // writing past a borrow field goes into what it borrows
        for (let step = target?.['type'] === 'member' ? target['source'] : undefined; step?.type === 'member'; step = step.source)
            if (this.places.borrowField(step))
            {
                const reference = this.evaluation.borrowOf(step);
                if (!reference?.exclusive)
                {
                    this.uses.needsExclusive(reference?.owners);
                    this.diagnostics.error(root!, 'Cannot write through a readonly borrow field');
                }
                return;
            }
        if (!written)
            return this.evaluation.evaluate(target);
        const loan = this.current.loan(root!['name']);
        if (written.ref && loan?.exclusive === false)
        {
            this.uses.needsExclusive(loan.owners);
            this.diagnostics.error(root!, `Cannot write through the readonly borrow '${root!['name']}'${this.uses.describe(root!['name'])}`);
        }
        this.uses.touch(root!, 'changed');
    }
}
