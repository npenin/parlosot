/** Evaluates the receiver and the arguments of one call, in order, and finds those that conflict with each other. */
import type { Node } from '../ast.js';
import type { Method } from '../class-info.js';
import type { ArgumentPassing } from './argument-passing.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Lending } from './lending.js';
import type { Locals } from './locals.js';
import { note, positionOf, unmarked } from './messages.js';
import type { Loan } from './state.js';

/** what a borrowed argument (or receiver) points into */
export type Borrowed = { owners: Set<string>, parents: Set<string> };

export class Arguments
{
    constructor(private readonly lending: Lending, private readonly locals: Locals, private readonly current: CurrentState,
        private readonly diagnostics: Diagnostics, private readonly passing: ArgumentPassing) { }

    /**
     * Evaluates the arguments of a call to `callee` (a function, method or constructor of this module, when known). The
     * result maps each parameter that was given a reference, and `this`, to what that reference points into.
     */
    evaluate(list: Node[], callee: Node | undefined, receiver?: { node: Node, method: Method }): Map<string, Borrowed>
    {
        const call = callee ? ` to '${callee['name']}'` : '';
        const temporaries: [string, Node, boolean][] = [];
        /** per parameter name: what its borrowed argument points into */
        const borrowed = new Map<string, Borrowed>();
        const hold = (node: Node, loan: Loan, self: boolean) =>
        {
            const temporary = this.current.hold(loan);
            temporaries.push([temporary, node, self]);
            return temporary;
        };

        // the receiver comes first, only reserved: the arguments may still read it
        let activate: (() => void) | undefined;
        if (receiver)
        {
            const { node, method } = receiver;
            const reference = this.lending.lend(node, method.exclusive, true, `Cannot call '${method.node['name']}' on a readonly borrow: it changes 'this'`);
            if (reference)
            {
                const parents = reference.parents ?? new Set<string>();
                const temporary = hold(node, { owners: reference.owners, exclusive: false, parents, at: positionOf(node) }, true);
                borrowed.set('this', { owners: reference.owners, parents });
                const local = this.locals.of(node);
                // (an array either way: arrays and Sets share no iteration in the self-compiled compiler)
                const direct: string[] = [];
                if (local && !local.ref)
                    direct.push(node['name'] as string);
                else
                    for (const owner of reference.owners)
                        direct.push(owner);
                if (method.exclusive)
                    activate = () =>
                    {
                        for (const owner of direct)
                            this.current.access(owner, 'changed', node, new Set([temporary, ...parents]));
                    };
            }
        }

        list.forEach((argument, index) =>
        {
            const parameter = callee?.['parameters'][index];
            const loan = this.passing.pass(argument, parameter, callee);
            if (!loan)
                return;
            if (parameter)
                borrowed.set(parameter.name, { owners: loan.owners, parents: loan.parents ?? new Set() });
            hold(argument, { owners: loan.owners, exclusive: parameter?.borrow ? parameter.borrow === 'exclusive' : loan.exclusive, parents: loan.parents, at: positionOf(argument) }, false);
        });

        // the call starts: from here an exclusive receiver excludes everything else
        activate?.();

        // every borrowed argument must have survived the evaluation of the others
        for (const [temporary, node, self] of temporaries)
        {
            const loan = this.current.loan(temporary);
            const dead = loan?.dead;
            if (dead)
            {
                const owner = unmarked(dead.owner);
                const holder = self ? 'the receiver of this call' : 'this argument';
                this.diagnostics.error(node, `'${owner}' is borrowed by ${holder} and ${dead.what} by another ${self ? 'part' : 'one'} of the same call${call}`
                    + note(loan.at, `'${owner}' is borrowed here, by ${holder}`)
                    // the call itself, when it is the exclusive receiver that conflicts with an argument
                    + note(dead.at, `'${owner}' is ${dead.what} here`)
                    + `\n  in this call:`);
            }
            this.current.forget(temporary);
        }
        return borrowed;
    }
}
