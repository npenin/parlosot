/** Gives a value to a local, where it is declared or assigned. */
import type { Node } from '../ast.js';
import { classNameOf, isSole, type ClassInfo } from '../class-info.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import { sinkFor, type Evaluation, type Origin } from './evaluation.js';
import type { Local, Locals } from './locals.js';
import { positionOf } from './messages.js';
import type { Uses } from './uses.js';

export class ValueBindings
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly locals: Locals, private readonly current: CurrentState,
        private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    /** `let a = ...` */
    declare(statement: Node): void
    {
        const initializer = statement['initializer'];
        const name = statement['name'];
        const declared = classNameOf(this.classes, statement['declaredType']);
        if (!initializer && isSole(this.classes, declared))
            this.diagnostics.shared(statement, declared!, `'${name}' needs a value where it is declared (null will do)`);
        const origin = this.evaluation.value(initializer, true, sinkFor(this.classes, statement['declaredType']));
        const dependencies = this.uses.dependenciesOf(origin);
        const className = origin?.from === 'new' ? origin.className
            : origin?.from === 'local' ? this.locals.get(origin.name)!.className
                : declared;
        if (!className)
            return;
        const local = this.locals.declare(name, className);
        if (!local)
        {
            if (dependencies)
                this.uses.keep(statement, dependencies.owners);
            if (isSole(this.classes, className))
                this.diagnostics.shared(statement, className, `'${String(name)}' is declared twice, and cannot be tracked under a reused name`);
            return;
        }
        if (dependencies)
            this.current.setLoan(name, { ...dependencies, at: positionOf(statement) });
        local.declaration = statement;
        this.addOrigin(local, origin);
    }

    /** `a = ...`, where `target` names `local` */
    assign(node: Node, target: Node, local: Local): void
    {
        if (local.ref)
            this.diagnostics.error(node, `'${target['name']}' is a borrow: it can only be assigned another borrow`);
        const origin = this.evaluation.value(node['right'], !local.ref, local.ref ? undefined : local.info.sole ? { expected: local.className } : {});
        const dependencies = this.uses.dependenciesOf(origin);
        this.addOrigin(local, origin);
        this.uses.replace(node, target);
        if (dependencies)
            this.current.setLoan(target['name'], { ...dependencies, at: positionOf(node) });
    }

    private addOrigin(local: Local, origin: Origin): void
    {
        if (origin?.from === 'local')
            local.origins.add(origin.name);
        else if (origin?.from !== 'new')
            local.unknownOrigin = true;
    }
}
