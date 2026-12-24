/** Sends every expression used in a way that may keep the object to what knows its kind. */
import { childrenOf, isFunction, type Node } from '../ast.js';
import type { Assignments } from './assignments.js';
import { isChoice, type Choices } from './choices.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Members } from './members.js';
import type { NewValues } from './new-values.js';
import type { Uses } from './uses.js';

/** the ownership operators that hand the object on without giving it up */
const lendingOperators = new Set(['borrow', 'borrow readonly', 'clone']);
const comparisons = new Set(['==', '===', '!=', '!==', 'instanceof']);

export class Expressions
{
    constructor(private readonly locals: Locals, private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly newValues: NewValues,
        private readonly choices: Choices, private readonly members: Members, private readonly assignments: Assignments, private readonly evaluation: Evaluation) { }

    evaluate(node: Node | undefined): void
    {
        if (!node)
            return;
        const local = this.locals.of(node);
        // a use this analysis does not know: the pointer may be kept
        if (local)
            return this.uses.escape(node, local);

        if (isFunction(node))
            return this.uses.capture(node);

        if (isChoice(node))
            return this.choices.evaluate(node);

        switch (node['type'])
        {
            case 'member':
                return this.members.evaluate(node);
            case 'call':
            case 'instantiate':
                return this.newValues.discard(node);
            case 'new':
                // an array or object literal: each entry is `{ source: value, member: index or key }`
                for (const entry of node['init'] as Node[])
                    this.evaluation.value(entry['source']);
                return;
            case 'assign':
                return this.assignments.assign(node);
            case 'binary': {
                if (node['operator'] === '=')
                    return this.assignments.assign(node);
                if (comparisons.has(node['operator']))
                {
                    this.evaluation.read(node['left']);
                    this.evaluation.read(node['right']);
                    return;
                }
                break;
            }
            case 'held':
                // the target is the node the body reads and writes: seen there
                this.evaluate(node['body']);
                return;
            case 'unary': {
                const operator = node['operator'];
                if (operator === 'move')
                {
                    this.evaluation.value(node['operand']);
                    return;
                }
                if (this.newValues.discardClone(node))
                    return;
                if (operator === '!' || operator === 'typeof')
                    return this.evaluation.read(node['operand']);
                if (operator === 'drop' && this.locals.of(node['operand']))
                    this.diagnostics.report(`'drop ${node['operand'].name}' has no value: it must be a statement of its own`, node['loc']);
                if (lendingOperators.has(operator))
                    return this.evaluate(node['operand']);
                break;
            }
        }
        for (const child of childrenOf(node))
            this.evaluate(child);
    }
}
