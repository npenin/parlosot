/** Expressions whose value is a reference. */
import { isBorrow, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Evaluation, Reference } from './evaluation.js';
import type { Flow } from './flow.js';
import type { Lending } from './lending.js';
import type { Places } from './places.js';
import { union } from './state.js';

export class References
{
    constructor(private readonly places: Places, private readonly current: CurrentState, private readonly flow: Flow,
        private readonly lending: Lending, private readonly evaluation: Evaluation) { }

    /**
     * The reference an expression makes: `borrow x`, a reference handed on by name, the result of a function returning
     * a borrow, or a choice between those. `undefined`, with nothing evaluated, when it is none of them.
     */
    borrowOf(node: Node): Reference | undefined
    {
        if (!this.places.isReference(node))
            return undefined;
        if (node['type'] === 'call')
            return this.evaluation.call(node);
        const field = this.places.borrowField(node);
        if (field)
            return this.lending.readField(node, field);
        if (node['type'] === 'ternary')
        {
            this.evaluation.read(node['first']);
            const branches: Reference[] = [];
            const branch = (value: Node) =>
            {
                const reference = this.borrowOf(value);
                if (reference)
                    branches.push(reference);
            };
            this.flow.either(() => branch(node['second']), () => branch(node['third']));
            if (!branches.length)
                return undefined;
            return {
                owners: union(branches.map(reference => reference.owners)),
                parents: union(branches.map(reference => reference.parents)),
                exclusive: branches.every(reference => reference.exclusive),
                className: branches[0]!.className,
            };
        }
        if (isBorrow(node))
            return this.lending.lend(node['operand'], node['operator'] === 'borrow');
        // handed on by name: it stands for the same borrow, not for one taken through it
        const current = this.current.loan(node['name']);
        const reference = this.lending.lend(node, !!current?.exclusive);
        return reference && { ...reference, parents: current?.parents, via: current?.via };
    }
}
