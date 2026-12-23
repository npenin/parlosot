/** `for (const x of xs)` over an owning array. */
import { isBorrow, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Flow } from './flow.js';
import type { Lending } from './lending.js';
import type { Locals } from './locals.js';
import { note, positionOf, unmarked } from './messages.js';
import type { Places } from './places.js';
import type { State } from './state.js';

export class ElementLoops
{
    constructor(private readonly places: Places, private readonly lending: Lending, private readonly locals: Locals,
        private readonly current: CurrentState, private readonly flow: Flow, private readonly diagnostics: Diagnostics) { }

    /**
     * `x` borrows from the array (exclusively with `of borrow xs`), and the array cannot change until the loop is left,
     * whether `x` is still used or not. `false` for any other loop
     */
    follow(statement: Node, runBody: () => void): boolean
    {
        const iterable = statement['iterable'] as Node;
        const array = isBorrow(iterable) ? iterable['operand'] as Node : iterable;
        const element = this.places.elementsOf(array);
        const name = statement['variable'] as string;
        if (element === undefined)
            return false;
        const reference = this.lending.lend(array, isBorrow(iterable) && iterable['operator'] === 'borrow');
        if (!reference)
            return true;
        const local = this.locals.declareElement(name, element);
        if (!local)
        {
            this.diagnostics.error(statement, `'${name}' is declared twice: an element of an array that owns it cannot be tracked under a reused name`);
            return true;
        }
        local.ref = true;

        const held = this.current.hold({ owners: reference.owners, exclusive: false, parents: reference.parents, at: positionOf(iterable) });
        const stillThere = (state: State | undefined) =>
        {
            const dead = state?.loans.get(held)?.dead;
            if (dead)
                this.diagnostics.error(statement['iterable'], `'${unmarked(dead.owner)}' is ${dead.what} while it is iterated over` + note(dead.at, `'${unmarked(dead.owner)}' is ${dead.what} here`));
        };
        this.flow.loop(jumps =>
        {
            const exit = this.flow.here();
            this.current.markPresent(name);
            this.current.setLoan(name, { owners: reference.owners, exclusive: reference.exclusive, parents: new Set([held, ...reference.parents ?? []]), at: positionOf(iterable) });
            runBody();
            this.flow.resume(jumps.continues);
            stillThere(this.current.save());
            for (const state of jumps.breaks)
                stillThere(state);
            return exit;
        });
        this.current.forget(held);
        this.current.forget(name);
        return true;
    }
}
