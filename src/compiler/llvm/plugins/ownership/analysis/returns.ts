/** `return` and `throw`: what leaves the function, and whether the reference it returns may leave. */
import { isIdentifier, type Node } from '../ast.js';
import type { ClassInfo } from '../class-info.js';
import type { Diagnostics } from './diagnostics.js';
import { sinkFor, type Evaluation } from './evaluation.js';
import type { Locals } from './locals.js';
import type { Places } from './places.js';
import { returnSources } from './return-sources.js';
import type { Uses } from './uses.js';

export class Returns
{
    /** what a returned reference may point into, for a function with a `borrow` return type */
    private sources: string[] = [];

    constructor(private readonly fn: Node, private readonly classes: Map<string, ClassInfo>, private readonly places: Places, private readonly locals: Locals,
        private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly evaluation: Evaluation) { }

    /** to call first: reads what the return type says */
    readSources(): void
    {
        if (!this.fn['returnBorrow'])
            return;
        const sources = returnSources(this.fn);
        if (typeof sources === 'string')
            this.diagnostics.report(sources, this.fn['loc']);
        else
            this.sources = sources;
    }

    evaluate(statement: Node): void
    {
        const returned = statement['value'];
        if (statement['statementKind'] === 'return' && this.fn['returnBorrow'])
            return this.returnReference(statement);
        if (returned && this.places.isReference(returned) && !this.locals.of(returned)?.info.copy)
            this.diagnostics.error(returned, `Returning a borrow needs a 'borrow' return type`);
        const sink = statement['statementKind'] === 'return' && !this.fn['isAsync'] ? sinkFor(this.classes, this.fn['returnType']) : undefined;
        this.evaluation.value(returned ?? statement['expression'], false, sink?.expected ? sink : undefined);
    }

    /** `return` in a function with a `borrow` return type: a reference into the parameters it names, and nothing else */
    private returnReference(statement: Node): void
    {
        const returned = statement['value'];
        const loan = returned ? this.evaluation.borrowOf(returned) : undefined;
        if (!loan)
        {
            this.evaluation.value(returned);
            this.diagnostics.error(statement, `'${this.fn['name']}' returns a borrow: this does not return one`);
            return;
        }
        if ((this.fn['returnBorrow'] as Node)['exclusive'] && !loan.exclusive)
        {
            this.uses.needsExclusive(loan.owners);
            this.diagnostics.error(returned, `'${this.fn['name']}' returns an exclusive borrow, not a readonly one`);
        }
        const through = isIdentifier(returned) ? ` through '${returned['name']}'` : '';
        for (const owner of loan.owners)
            if (!owner.startsWith('@'))
                this.diagnostics.error(returned, `Returns a borrow of the local '${owner}'${through}, which is released when '${this.fn['name']}' returns`);
            else if (this.sources.length && !this.sources.includes(owner.substring(1)))
                this.diagnostics.error(returned, `Returns a borrow of '${owner.substring(1)}', which is not in the 'borrow(${this.sources.join(', ')})' of the return type${through && ` (returned${through})`}`);
    }
}
