/** Reports what is wrong in one function, at most once per node. */
import type { Node, Report } from '../ast.js';
import { isSole, type ClassInfo } from '../class-info.js';

export class Diagnostics
{
    private readonly reported = new Set<Node>();

    constructor(private readonly classes: Map<string, ClassInfo>, private readonly reportTo: Report) { }

    /** (through a local: a field holding a function is not called as a method by the self-compiled compiler) */
    report(message: string, loc: unknown): void
    {
        const report: Report = this.reportTo;
        report(message, loc);
    }

    error(node: Node, message: string): void
    {
        if (this.reported.has(node))
            return;
        this.reported.add(node);
        this.report(message, node['loc']);
    }

    shared(node: Node, className: string, why: string): void
    {
        this.error(node, `A '${className}' has exactly one owner (its class has drop(), or belongs to one that does or has owned fields): ${why}`);
    }

    /** a call or `new` whose result nothing takes: a destructible one would never be destroyed */
    discarded(node: Node, className: string | undefined): void
    {
        if (isSole(this.classes, className))
            this.shared(node, className!, `bind this one to a local first`);
    }
}
