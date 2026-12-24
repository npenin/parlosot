/** Expressions that only look at an object, without taking anything from it. */
import { rootOf, type Node } from '../ast.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Places } from './places.js';
import type { Uses } from './uses.js';

export class Looks
{
    constructor(private readonly places: Places, private readonly locals: Locals, private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    /** an expression that only looks at the object: a condition, a comparison */
    read(node: Node | undefined): void
    {
        if (!node)
            return;
        if (this.locals.of(node))
            this.uses.touch(node, 'read');
        else if (node['type'] === 'call')
        {
            const result = this.evaluation.call(node);
            if (!result)
                this.diagnostics.discarded(node, this.places.resultClass(node));
        }
        else if (this.places.owningField(node))
            this.look(node);
        else
            this.evaluation.evaluate(node);
    }

    /** looks at a place without taking anything from it */
    look(node: Node): void
    {
        const root = rootOf(node);
        if (this.locals.of(root))
            this.uses.touch(root, 'read');
        else if (root['type'] === 'call')
            this.evaluation.call(root);
        else
            this.evaluation.evaluate(root);
    }
}
