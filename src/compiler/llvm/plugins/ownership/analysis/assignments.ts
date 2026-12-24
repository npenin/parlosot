/** Tells apart what a declaration or an assignment changes: a local that holds a reference, one that holds a value, or a field. */
import { isIdentifier, type Node } from '../ast.js';
import type { FieldValues } from './field-values.js';
import type { Locals } from './locals.js';
import type { ReferenceBindings } from './reference-bindings.js';
import type { ValueBindings } from './value-bindings.js';
import type { Writes } from './writes.js';

export class Assignments
{
    constructor(private readonly locals: Locals, private readonly references: ReferenceBindings, private readonly values: ValueBindings,
        private readonly fieldValues: FieldValues, private readonly writes: Writes) { }

    declare(statement: Node): void
    {
        const name = statement['name'];
        if (typeof name === 'string' && this.references.bind(name, statement, statement['initializer']))
            return;
        this.values.declare(statement);
    }

    assign(node: Node): void
    {
        const target = node['left'];
        const local = this.locals.of(target);
        if (isIdentifier(target) && this.references.bind(target['name'], node, node['right']))
            return;
        if (local)
            return this.values.assign(node, target, local);
        if (this.fieldValues.storeBorrow(node))
            return;
        this.fieldValues.store(node);
        this.writes.write(target);
    }
}
