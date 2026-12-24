/** Checks the value an assignment gives to a field or an element, and marks the object it replaces. */
import { memberName, thisField, type Node } from '../ast.js';
import type { ClassInfo } from '../class-info.js';
import { elementClass } from '../owned-array.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation } from './evaluation.js';
import type { Marks } from './marks.js';
import type { Places } from './places.js';

export class FieldValues
{
    /** `constructedClass`: the class whose constructor is analysed, if it is one */
    constructor(private readonly constructedClass: ClassInfo | undefined, private readonly classes: Map<string, ClassInfo>, private readonly places: Places,
        private readonly diagnostics: Diagnostics, private readonly marks: Marks, private readonly evaluation: Evaluation) { }

    /** `this.field = parameter` for a borrow field, in a constructor; `false`, with nothing evaluated, for anything else */
    storeBorrow(node: Node): boolean
    {
        const field = thisField(node['left']);
        const stored = field === undefined ? undefined : this.constructedClass?.borrowFields.get(field);
        if (!stored)
            return false;
        // the new value may keep what its borrow parameters point to
        const reference = this.evaluation.borrowOf(node['right']);
        if (!reference)
        {
            this.evaluation.value(node['right']);
            this.diagnostics.error(node, `The borrow field '${field}' needs a borrow`);
            return true;
        }
        if (stored.exclusive && !reference.exclusive)
            this.diagnostics.error(node, `The borrow field '${field}' needs an exclusive borrow, not a readonly one`);
        for (const owner of reference.owners)
            if (!owner.startsWith('@'))
                this.diagnostics.error(node, `The borrow field '${field}' would borrow the local '${owner}'`);
        return true;
    }

    store(node: Node): void
    {
        const target = node['left'];
        if (target?.type === 'member' && this.places.borrowField(target))
            this.diagnostics.error(target, 'A borrow field is only set by the constructor');
        const array = target?.type === 'member' ? this.classes.get(this.places.placeClass(target['source']) ?? '') : undefined;
        if (array?.element !== undefined)
        {
            if (elementClass(array, target['member']) === undefined)
                this.diagnostics.error(node, `'${memberName(target['member'])}' of an array that owns its elements cannot be set`);
            // the index is evaluated again to destroy the element it replaces
            else if (target['member']['type'] !== 'const' && target['member']['type'] !== 'param')
                this.diagnostics.error(node, 'Index an array that owns its elements with a number or a variable to assign to it');
        }
        // the value first: it may read what is written
        const field = this.places.owningField(target);
        this.evaluation.value(node['right'], false, field ? { expected: field } : undefined);
        if (field)
        {
            // the previous object of the field is destroyed, which needs the path to it a second time
            for (let step: Node = target; step['type'] !== 'param'; step = step['source'])
                if (step['type'] !== 'member')
                {
                    this.diagnostics.error(node, 'Assign an owned field through a local, not through a call');
                    break;
                }
            this.marks.fieldAssigned(node, field);
        }
    }
}
