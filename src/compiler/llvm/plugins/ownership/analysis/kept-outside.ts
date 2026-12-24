/** Refuses giving an object to a function that is not owned: what it keeps is out of reach of these checks. */
import { createdClass, isIdentifier, type Node } from '../ast.js';
import type { Declarations } from '../declarations.js';
import { isLend } from '../lend.js';
import type { Diagnostics } from './diagnostics.js';
import type { Locals } from './locals.js';
import type { Places } from './places.js';

export class KeptOutside
{
    constructor(private readonly declarations: Declarations, private readonly places: Places, private readonly locals: Locals, private readonly diagnostics: Diagnostics) { }

    /** `callee`: the function of this module that is called, if it is one */
    check(node: Node, callee: Node | undefined): void
    {
        const method = node['method'];
        const { checked, external } = this.declarations;
        // a module function that is not owned, or `std:libc`: what they get is out of reach of these checks
        if (!node['source'] && isIdentifier(method) && !this.locals.of(method) && !this.locals.declares(method['name'])
            && (callee ? !checked.has(callee) : external.has(method['name'])))
            for (const argument of node['arguments'] as Node[])
                this.checkArgument(argument, method['name']);
    }

    /** `argument` is given to `name`, which is not owned: only copies and pointers may be */
    private checkArgument(argument: Node, name: string): void
    {
        const value = argument['type'] === 'unary' && argument['operator'] === 'move' ? argument['operand'] : argument;
        const local = this.locals.of(value);
        const className = local ? (local.ref ? undefined : local.className) : createdClass(value) ?? this.places.clonedClass(value);
        const info = className === undefined ? undefined : this.declarations.classes.get(className);
        if (info && !info.copy && !isLend(className))
            this.diagnostics.error(argument, `'${name}' is not owned: it cannot be given ${local ? `'${value['name']}'` : `a new '${className}'`}, only copy values and pointers`);
    }
}
