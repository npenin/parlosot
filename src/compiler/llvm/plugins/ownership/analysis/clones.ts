/** `clone x`: says how the new instance is made, or why it cannot be. */
import type { Node } from '../ast.js';
import type { ClassInfo } from '../class-info.js';
import type { Diagnostics } from './diagnostics.js';
import type { Origin } from './evaluation.js';
import type { Lending } from './lending.js';
import type { Marks } from './marks.js';

export class Clones
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly lending: Lending, private readonly marks: Marks, private readonly diagnostics: Diagnostics) { }

    clone(node: Node, className: string): Origin
    {
        const info = this.classes.get(className)!;
        if (info.borrowFields.size)
            this.diagnostics.error(node, `A '${className}' holds borrows: it cannot be cloned yet`);
        else if (info.plain && !info.cloneMethod)
            this.diagnostics.error(node, `Cannot clone a '${className}': a plain class needs a 'clone()' saying how to copy it`);
        else if (info.sole && !info.cloneable)
            this.diagnostics.error(node, `Cannot clone a '${className}': it has drop() (or a field that does), so give it a 'clone()' saying how to copy it`);
        const method = info.copy ? undefined : info.cloneMethod;
        // reading the original, unless its clone() changes it
        this.lending.lend(node['operand'], !!method && !!info.methods.get('clone')?.exclusive);
        this.marks.cloned(node, className, info.sole ? 'glue' : method ? 'method' : 'shallow');
        return { from: 'new', className };
    }
}
