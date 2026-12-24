/** Expressions whose value is taken: what they give away, and what cannot be given away. */
import { isBorrow, isIdentifier, type Node } from '../ast.js';
import { isChoice, type Choices } from './choices.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation, Origin, Sink } from './evaluation.js';
import type { Locals } from './locals.js';
import type { NewValues } from './new-values.js';
import type { Places } from './places.js';
import type { Uses } from './uses.js';

export class Values
{
    constructor(private readonly places: Places, private readonly locals: Locals, private readonly uses: Uses, private readonly diagnostics: Diagnostics,
        private readonly newValues: NewValues, private readonly choices: Choices, private readonly evaluation: Evaluation) { }

    /** an expression whose value is taken (initializer, argument, returned value, ...) */
    value(node: Node | undefined, intoLocal: boolean = false, sink?: Sink): Origin
    {
        if (!node)
            return undefined;
        const local = this.locals.of(node);
        if (local)
        {
            if (local.info.sole && !local.ref && !sink)
                this.diagnostics.shared(node, local.className, `'${node['name']}' cannot be given away here, only to a local, an owned field, an owned parameter or the caller`);
            if (this.uses.holdsBorrows(local) && !intoLocal)
            {
                // first, as only one error is reported per node and this one says what to change
                this.diagnostics.error(node, `'${node['name']}' holds borrows: it can only be kept in a local or lent, not passed, returned or stored yet`);
                this.uses.escape(node, local);
                return undefined;
            }
            return this.uses.take(node, local, 'move');
        }
        if (this.places.borrowField(node))
        {
            this.evaluation.borrowOf(node);
            this.diagnostics.error(node, 'Cannot move out of a borrow field');
            return undefined;
        }
        if (this.places.owningField(node))
        {
            // refused there
            this.evaluation.evaluate(node);
            return undefined;
        }
        if (node['type'] === 'unary' && node['operator'] === 'move')
        {
            const moved = this.locals.of(node['operand']);
            if (!moved || this.uses.holdsBorrows(moved))
                return this.value(node['operand'], intoLocal, sink);
            if (moved.info.sole && !moved.ref && !sink)
                this.diagnostics.shared(node['operand'], moved.className, `'${node['operand']['name']}' cannot be given away here, only to a local, an owned field, an owned parameter or the caller`);
            return this.uses.take(node['operand'], moved, 'move', true);
        }
        if (this.places.returnsBorrow(node))
        {
            this.evaluation.call(node);
            this.diagnostics.error(node, `Cannot move out of a borrow: '${this.places.calleeOf(node)!.fn['name']}' returns one`);
            return undefined;
        }
        if (isBorrow(node) && this.places.placeClass(node['operand']) !== undefined)
        {
            this.diagnostics.error(node, 'A borrow cannot be stored or returned yet');
            return undefined;
        }
        if (isChoice(node))
            return this.choices.value(node, sink);
        const made = this.newValues.value(node, intoLocal, sink);
        if (made)
            return made.origin;
        this.evaluation.evaluate(node);
        if (sink?.expected && node['value'] !== null && !(isIdentifier(node) && (node['name'] === 'null' || node['name'] === 'undefined')))
            this.diagnostics.shared(node, sink.expected, 'this value may be shared (it does not come from `new`, a local or an owned function of this module)');
        return undefined;
    }
}
