/** Follows the paths through a function: what is known after branches, loops and jumps, and which blocks a path leaves. */
import type { Node } from '../ast.js';
import type { CurrentState } from './current-state.js';
import type { Locals } from './locals.js';
import { fork, join, sameState, type State } from './state.js';

/** the states at the jumps out of a loop or `switch`; `depth`: how many blocks are open around it */
export type Jumps = { breaks: State[], continues: State[], depth: number };

export class Flow
{
    private readonly jumps: Jumps[] = [];
    /** the locals of each enclosing block, innermost last */
    private readonly scopes: string[][] = [];

    constructor(private readonly current: CurrentState, private readonly locals: Locals) { }

    get reachable(): boolean
    {
        return !!this.current.save();
    }

    /** a copy of what is known here, for a path that leaves from here */
    here(): State | undefined
    {
        return fork(this.current.save());
    }

    /** the paths that left with `states` come back here */
    resume(states: State[]): void
    {
        for (const state of states)
            this.current.restore(join(this.current.save(), state));
    }

    either(first: () => unknown, second: () => unknown): void
    {
        const before = this.here();
        first();
        const afterFirst = this.current.save();
        this.current.restore(before);
        second();
        this.current.restore(join(afterFirst, this.current.save()));
    }

    /** runs `iteration` until the state at the head of the loop is stable; it returns the state when the loop exits */
    loop(iteration: (jumps: Jumps) => State | undefined): void
    {
        let head = this.current.save();
        while (true)
        {
            const jumps: Jumps = { breaks: [], continues: [], depth: this.scopes.length };
            this.current.restore(fork(head));
            this.jumps.push(jumps);
            let exit = iteration(jumps);
            this.jumps.pop();
            const next = join(head, this.current.save());
            if (sameState(head, next))
            {
                for (const state of jumps.breaks)
                    exit = join(exit, state);
                this.current.restore(exit);
                return;
            }
            head = next;
        }
    }

    /** the clauses of a `switch`: each is entered from the top, or by falling through from the one before */
    clauses(bodies: Node[][], hasDefault: boolean, run: (body: Node[]) => void): void
    {
        const entry = this.current.save();
        // `continue` belongs to the enclosing loop
        const jumps: Jumps = { breaks: [], continues: this.jumps.at(-1)?.continues ?? [], depth: this.scopes.length };
        this.jumps.push(jumps);
        let fallThrough: State | undefined;
        for (const body of bodies)
        {
            this.current.restore(join(fork(entry), fallThrough));
            run(body);
            fallThrough = this.current.save();
        }
        this.jumps.pop();
        let exit = join(fallThrough, hasDefault ? undefined : entry);
        for (const state of jumps.breaks)
            exit = join(exit, state);
        this.current.restore(exit);
    }

    attempt(body: () => void, handler: () => void): void
    {
        const before = this.here();
        body();
        const afterBody = this.current.save();
        // the exception may come before or after any move of the body
        this.current.restore(join(before, fork(afterBody)));
        handler();
        this.current.restore(join(afterBody, this.current.save()));
    }

    /** `break` or `continue` */
    jump(kind: 'breaks' | 'continues', statement: Node): void
    {
        const jumps = this.jumps.at(-1);
        if (jumps)
        {
            this.leave(jumps.depth, statement);
            jumps[kind].push(this.current.save()!);
        }
        this.stop();
    }

    /** nothing after this point is reached from it */
    stop(): void
    {
        this.current.restore(undefined);
    }

    /** `run` adds the locals the block declares to the list it is given */
    block(statement: Node, run: (declared: string[]) => void): void
    {
        const declared: string[] = [];
        this.scopes.push(declared);
        run(declared);
        this.leave(this.scopes.length - 1, statement);
        this.scopes.pop();
        for (const name of declared)
            this.current.forget(name);
    }

    /** the locals of the blocks from `depth` inwards are released here: references to them end */
    private leave(depth: number, statement: Node): void
    {
        for (const scope of this.scopes.slice(depth))
            for (const name of scope)
                if (!this.locals.get(name)!.ref)
                    this.current.access(name, 'released at the end of its scope', statement);
    }
}
