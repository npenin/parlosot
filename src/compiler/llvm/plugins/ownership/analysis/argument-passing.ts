/** Gives one argument to one parameter: lent, moved in, or refused. */
import { isBorrow, type Node } from '../ast.js';
import { classNameOf, isSole } from '../class-info.js';
import type { Declarations } from '../declarations.js';
import { isFollowed } from '../followed-methods.js';
import { countDeclarations } from './declared-names.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation, Reference } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Uses } from './uses.js';

export class ArgumentPassing
{
    constructor(private readonly declarations: Declarations, private readonly locals: Locals, private readonly uses: Uses,
        private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    /** the result is the reference that was given, if the argument is one */
    pass(argument: Node, parameter: Node | undefined, callee: Node | undefined): Reference | undefined
    {
        const { classes, checked } = this.declarations;
        const owner = this.locals.of(argument);
        // a copy class reference given to a parameter taking a value is copied
        const copied = owner?.ref && owner.info.copy && !parameter?.['borrow'];
        const loan = copied ? undefined : this.evaluation.borrowOf(argument);
        if (!loan)
        {
            if (parameter?.['borrow'] && owner)
                this.diagnostics.error(argument, `'${argument['name']}' is borrowed by the parameter '${parameter['name']}': pass 'borrow ${argument['name']}'`);
            const followed = callee && isFollowed(checked, callee) && !callee['isAsync'] && parameter && !parameter['borrow'];
            const expected = followed ? classNameOf(classes, parameter['declaredType']) : undefined;
            this.evaluation.value(argument, false, isSole(classes, expected) ? { expected } : undefined);
            return undefined;
        }
        if (!callee || !isFollowed(checked, callee))
            this.diagnostics.error(argument, 'A borrow can only be passed to an owned function of this module');
        else if (!parameter?.['borrow'])
            this.diagnostics.error(argument, `Cannot move out of a borrow: parameter '${parameter?.['name']}' takes ownership`);
        else if (parameter['borrow'] === 'exclusive' && !loan.exclusive)
        {
            this.uses.needsExclusive(loan.owners);
            const hint = isBorrow(argument) ? `: write 'borrow' instead of 'borrow readonly'` : this.uses.describe(argument['name']);
            this.diagnostics.error(argument, `Parameter '${parameter['name']}' needs an exclusive borrow, not a readonly one${hint}`);
        }
        // only a parameter whose uses are checked is known not to keep what it is given
        else if (!this.isChecked(callee, parameter))
            this.uses.keep(argument, loan.owners);
        return loan;
    }

    private isChecked(callee: Node, parameter: Node): boolean
    {
        return !callee['isAsync'] && !!callee['body'] && !!classNameOf(this.declarations.classes, parameter['declaredType']) && countDeclarations(callee).get(parameter['name']) === 1;
    }
}
