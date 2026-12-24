/** `a.b` as an expression: whether reading it can hand on the object it is read from. */
import { memberName, type Node } from '../ast.js';
import type { ClassInfo } from '../class-info.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Looks } from './looks.js';
import type { Places } from './places.js';
import type { Uses } from './uses.js';

export class Members
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly places: Places, private readonly locals: Locals, private readonly uses: Uses,
        private readonly diagnostics: Diagnostics, private readonly looks: Looks, private readonly evaluation: Evaluation) { }

    evaluate(node: Node): void
    {
        if (this.places.borrowField(node))
        {
            // an unknown use of what a field borrows
            const reference = this.evaluation.borrowOf(node);
            if (reference)
                this.uses.keep(node, reference.owners);
            return;
        }

        const owning = this.places.owningField(node);
        if (owning)
        {
            this.looks.look(node);
            this.diagnostics.shared(node, owning, `it cannot be taken out of the field '${memberName(node['member'])}': borrow it`);
            return;
        }

        const target = this.locals.of(node['source']);
        const member = node['member'];
        if (target)
        {
            const field = member?.value ?? member?.name;
            this.uses.touch(node['source'], 'read');
            // an owner: anything but a scalar field can hand a pointer on. A reference: only a method can hand on the object
            if (!target.ref && !target.info.scalarFields.has(field))
            {
                // anything but a field, a method taken as a value for instance, keeps the object
                if (target.info.sole && !target.info.fields.has(field))
                    this.diagnostics.shared(node, target.className, `'${node['source']['name']}.${field}' would keep it`);
                target.escapes = true;
            }
            if (target.ref && !target.info.fields.has(field))
                this.uses.keepBorrowed(node['source']);
        }
        else if (this.places.borrowField(node['source']))
            // reading through a borrow field: only a method could hand the object on
            {
                const reference = this.evaluation.borrowOf(node['source']);
                if (reference && !this.classes.get(reference.className)!.fields.has(member?.value ?? member?.name))
                    this.uses.keep(node, reference.owners);
            }
        else if (this.places.owningField(node['source']))
            this.looks.look(node['source']);
        else if (this.places.returnsBorrow(node['source']))
        {
            const result = this.evaluation.call(node['source']);
            // reading a field of the result is fine, a method of it may keep it
            if (result && !this.classes.get(result.className)!.fields.has(memberName(member)))
                this.uses.keep(node, result.owners);
        }
        else
            this.evaluation.evaluate(node['source']);
        if (member?.type !== 'const')
            this.evaluation.evaluate(member);
    }
}
