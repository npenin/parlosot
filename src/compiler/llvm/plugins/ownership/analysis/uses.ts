/** What one use of a local does: it must still be there and its borrow valid, and other references may end with it. */
import { isIdentifier, rootOf, visit, type Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Origin } from './evaluation.js';
import type { Local, Locals } from './locals.js';
import type { Marks } from './marks.js';
import { note, onLine, positionOf, unmarked } from './messages.js';
import type { Access, Loan } from './state.js';

export class Uses
{
    /** whether something needed more than a readonly borrow of `this` */
    private needsThis = false;

    constructor(private readonly locals: Locals, private readonly current: CurrentState, private readonly diagnostics: Diagnostics, private readonly marks: Marks) { }

    get changesThis(): boolean
    {
        return this.needsThis;
    }

    /** something wants to change what `owners` point to, and only has a readonly borrow of it */
    needsExclusive(owners: Iterable<string> | undefined): void
    {
        if (new Set(owners).has('@this'))
            this.needsThis = true;
    }

    /** the local named by `node` is used here: its value must still be there, and its borrow still valid */
    check(node: Node): void
    {
        const name = node['name'];
        const use = positionOf(node);
        const moved = this.current.moved(name);
        if (moved)
            this.diagnostics.error(node, `Use of moved value '${name}'${moved.at ? ` (moved${onLine(moved.at)})` : ''}`
                + note(moved.at, `'${name}' is ${moved.how} here`, use)
                + (use ? `\n  '${name}' is used here:` : ''));
        const loan = this.current.loan(name);
        const dead = loan?.dead;
        if (dead)
        {
            const owner = unmarked(dead.owner);
            const through = dead.through ? `, through '${dead.through}'` : '';
            // the end of a block has no position of its own: point at what goes with it
            const released = dead.what === 'released at the end of its scope';
            this.diagnostics.error(node, `'${name}' borrows '${owner}', which was ${dead.what}${released ? '' : onLine(dead.at)} while borrowed`
                + note(loan.at, `'${owner}' is borrowed ${loan.exclusive ? 'exclusively' : 'readonly'} here, by '${name}'${loan.via ? `, from '${loan.via}'` : ''}`)
                + (released
                    ? note(positionOf(this.locals.get(dead.owner)?.declaration), `'${owner}' is declared here, and goes out of scope with its block`)
                    : note(dead.at, `'${owner}' is ${dead.what} here${through}`, use))
                + (use ? `\n  '${name}' is used here:` : ''));
        }
    }

    /** what the reference `name` points into, to end a message about it */
    describe(name: string): string
    {
        const loan = this.current.loan(name);
        if (!loan)
            return '';
        if (loan.owners.size === 1 && loan.owners.has(`@${name}`))
            return ` ('${name}' is a ${loan.exclusive ? 'exclusive' : 'readonly'} borrow parameter)`;
        const owners = [...loan.owners].map(owner => `'${unmarked(owner)}'`).join(' or ');
        return owners && ` ('${name}' borrows ${owners}${loan.at ? `, since line ${loan.at.line}` : ''})`;
    }

    /** a use of a local, owner or reference */
    touch(node: Node, what: Access): void
    {
        const name = node['name'];
        this.check(node);
        if (!this.locals.get(name)!.ref)
            return this.current.access(name, what, node);
        const loan = this.current.loan(name);
        for (const owner of loan?.owners ?? [])
            this.current.access(owner, what, node, this.current.lineage(name));
    }

    /** the value behind these owners may now be kept by someone: it can no longer be released */
    keep(node: Node, owners: Iterable<string>): void
    {
        const root = rootOf(node);
        const used = isIdentifier(root) ? root['name'] as string : undefined;
        for (const owner of owners)
            if (owner.startsWith('@'))
                this.diagnostics.error(node, `'${owner.substring(1)}' is borrowed: it cannot be kept, stored or captured, nor have a method called that may keep it${used && used !== unmarked(owner) ? ` (here through '${used}')` : ''}`);
            else
            {
                const local = this.locals.get(owner)!;
                if (local.info.sole)
                    this.diagnostics.shared(node, local.className, `'${owner}' cannot be shared here (stored, captured, cast, or given to code that may keep it)`);
                local.escapes = true;
            }
    }

    /** what the reference named by `node` points into may now be kept */
    keepBorrowed(node: Node): void
    {
        this.keep(node, this.current.loan(node['name'])?.owners ?? []);
    }

    escape(node: Node, local: Local): void
    {
        if (local.info.sole && !local.ref)
            this.diagnostics.shared(node, local.className, `'${node['name']}' cannot be shared here (stored, captured, cast, or given to code that may keep it)`);
        this.touch(node, 'changed');
        if (local.ref)
            this.keepBorrowed(node);
        else
        {
            local.escapes = true;
            // whoever gets the value can read its borrow fields
            if (this.holdsBorrows(local))
                this.keep(node, this.closure(this.current.loan(node['name'])?.owners ?? []));
        }
    }

    /** a closure captures the pointer and may outlive the scope, whatever it does with it */
    capture(fn: Node): void
    {
        visit(fn['body'], inner =>
        {
            const captured = this.locals.of(inner);
            if (captured)
                this.escape(inner, captured);
        });
    }

    /** the value of a local is taken: moved out, or duplicated for a copy class */
    take(node: Node, local: Local, use: 'move' | 'drop', explicit: boolean = false): Origin
    {
        const copied = use === 'move' && local.info.copy;
        if (local.ref && (!copied || explicit))
        {
            this.check(node);
            this.diagnostics.error(node, `Cannot move out of a borrow ('${node['name']}')${this.describe(node['name'])}`);
            return undefined;
        }
        const how = use === 'drop' ? 'dropped' : 'moved';
        this.touch(node, copied ? 'read' : how);
        this.marks.taken(node, node['name'], copied ? 'copy' : use);
        if (!copied)
            this.current.markMoved(node['name'], { how, at: positionOf(node) });
        return { from: 'local', name: node['name'] };
    }

    /** the assignment `node` gives the local named by `target` another value */
    replace(node: Node, target: Node): void
    {
        this.current.access(target['name'], 'changed', target);
        this.marks.assigned(node, target['name']);
        this.current.markPresent(target['name']);
    }

    /** an owner of a class with borrow fields */
    holdsBorrows(local: Local | undefined): boolean
    {
        return !!local && !local.ref && local.info.borrowFields.size > 0;
    }

    /** `owners` plus what the values among them borrow, transitively */
    closure(owners: Iterable<string>): Set<string>
    {
        const result = new Set(owners);
        // a `Set` also visits what is added while it is iterated
        for (const owner of result)
            if (this.holdsBorrows(this.locals.get(owner)))
                for (const dependency of this.current.loan(owner)?.owners ?? [])
                    result.add(dependency);
        return result;
    }

    /** what a value taken into a local borrows: from `new`, or moved along with another local */
    dependenciesOf(origin: Origin): Loan | undefined
    {
        if (origin?.from === 'new')
            return origin.dependencies;
        const loan = origin?.from === 'local' && this.holdsBorrows(this.locals.get(origin.name)) ? this.current.loan(origin.name) : undefined;
        return loan && { owners: loan.owners, parents: loan.parents, exclusive: loan.exclusive };
    }
}
