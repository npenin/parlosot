/** What a call that is not followed does to the object it is made on, if any. */
import { memberName, receiverOf, rootOf, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Uses } from './uses.js';

export class UnknownReceiver
{
    constructor(private readonly locals: Locals, private readonly current: CurrentState, private readonly uses: Uses,
        private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    evaluate(node: Node): void
    {
        const method = node['method'];
        const receiver = receiverOf(node);
        const root = receiver && rootOf(receiver);
        const target = root && this.locals.of(root);
        if (!target)
        {
            this.evaluation.evaluate(node['source']);
            this.evaluation.evaluate(method);
            return;
        }
        if (target.ref)
        {
            let first = receiver!;
            while (first !== root && first['source'] !== root)
                first = first['source'];
            const field = memberName(first === root ? (node['source'] ? method : method['member']) : first['member']);
            // the method of a field gets that object, and a function held by a field gets none: the borrowed one is not kept
            if (target.info.fields.has(field) && !target.info.borrowFields.has(field))
            {
                if (first === root || target.info.scalarFields.has(field))
                    return this.uses.touch(root!, 'read');
                const loan = this.current.loan(root!['name']);
                if (!loan?.exclusive)
                {
                    this.uses.needsExclusive(loan?.owners);
                    this.diagnostics.error(root!, `Cannot call a method through the readonly borrow '${root!['name']}': it may change it${this.uses.describe(root!['name'])}`);
                }
                return this.uses.touch(root!, 'changed');
            }
        }
        // an unknown method may keep the object
        this.uses.escape(root!, target);
    }
}
