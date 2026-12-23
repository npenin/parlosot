/** Expressions that make a new object: `new`, `clone`, an owning array literal, and calls that hand one over. */
import { createdClass, isIdentifier, type Node } from '../ast.js';
import { classNameOf, isSole } from '../class-info.js';
import type { Declarations } from '../declarations.js';
import { isFollowed } from '../followed-methods.js';
import { isArrayLiteral } from '../owned-array.js';
import type { Arguments } from './arguments.js';
import type { Clones } from './clones.js';
import type { Diagnostics } from './diagnostics.js';
import type { Evaluation, Origin, Sink } from './evaluation.js';
import type { Places } from './places.js';
import { union, type Loan } from './state.js';
import type { Uses } from './uses.js';

export class NewValues
{
    constructor(private readonly declarations: Declarations, private readonly places: Places, private readonly uses: Uses, private readonly diagnostics: Diagnostics,
        private readonly clones: Clones, private readonly args: Arguments, private readonly evaluation: Evaluation) { }

    /** the new object `node` makes for whoever takes it; `undefined`, with nothing evaluated, when it makes none */
    value(node: Node, intoLocal: boolean, sink: Sink | undefined): { origin: Origin } | undefined
    {
        const { classes, checked } = this.declarations;
        const cloned = this.places.clonedClass(node);
        if (cloned)
        {
            if (isSole(classes, cloned) && !sink)
                this.diagnostics.shared(node, cloned, 'this clone would have no owner here: bind it to a local first');
            return { origin: this.clones.clone(node, cloned) };
        }
        if (isArrayLiteral(node))
        {
            const array = this.literal(node, sink);
            return array === undefined ? undefined : { origin: { from: 'new', className: array } };
        }
        if (node['type'] === 'instantiate')
        {
            const { className, dependencies } = this.construct(node);
            if (dependencies && !intoLocal)
            {
                this.diagnostics.error(node, `A '${className}' holds borrows: it can only be kept in a local, not passed, returned or stored yet`);
                this.uses.keep(node, dependencies.owners);
            }
            if (isSole(classes, className) && !sink)
                this.diagnostics.shared(node, className!, 'this new one would have no owner here: bind it to a local first');
            return { origin: className ? { from: 'new', className, dependencies } : undefined };
        }
        const lend = this.places.lendCall(node);
        if (lend)
        {
            this.evaluation.call(node);
            if (isSole(classes, lend.result) && !sink)
                this.diagnostics.shared(node, lend.result, 'this result would have no owner here: bind it to a local first');
            return { origin: classes.has(lend.result) ? { from: 'new', className: lend.result } : undefined };
        }
        // the result of an owned function of this module that returns a destructible value: a new owner
        if (node['type'] === 'call')
        {
            const callee = this.places.calleeOf(node)?.fn;
            const className = callee && isFollowed(checked, callee) && !callee['isAsync'] ? classNameOf(classes, callee['returnType']) : undefined;
            if (isSole(classes, className))
            {
                this.evaluation.call(node);
                if (!sink)
                    this.diagnostics.shared(node, className!, 'this result would have no owner here: bind it to a local first');
                return { origin: { from: 'new', className: className! } };
            }
        }
        return undefined;
    }

    /** `new` or a call whose object nothing takes */
    discard(node: Node): void
    {
        if (node['type'] === 'instantiate')
        {
            const { className, dependencies } = this.construct(node);
            this.diagnostics.discarded(node, className);
            if (dependencies)
                this.uses.keep(node, dependencies.owners);
            return;
        }
        const result = this.evaluation.call(node);
        if (result)
            this.uses.keep(node, result.owners);
        else
            this.diagnostics.discarded(node, this.places.resultClass(node));
    }

    /** `clone x` whose object nothing takes; `false`, with nothing evaluated, when `node` is not one */
    discardClone(node: Node): boolean
    {
        const cloned = this.places.clonedClass(node);
        if (!cloned)
            return false;
        this.clones.clone(node, cloned);
        this.diagnostics.discarded(node, cloned);
        return true;
    }

    /**
     * Evaluates `new C(...)`. For a class with borrow fields, the result is what the new value depends on: what was
     * borrowed for the constructor parameters that end up in those fields.
     */
    private construct(node: Node): { className: string | undefined, dependencies: Loan | undefined }
    {
        const className = createdClass(node)!;
        const info = this.declarations.classes.get(className);
        const borrowed = this.args.evaluate(node['callExpression'].arguments, info?.constructorNode);
        if (!info?.borrowFields.size)
            return { className: info && className, dependencies: undefined };
        const stored = [...info.storedParameters].map(parameter => borrowed.get(parameter));
        const exclusive = [...info.borrowFields.values()].some(field => field.exclusive);
        return { className, dependencies: { owners: union(stored.map(value => value?.owners)), parents: union(stored.map(value => value?.parents)), exclusive } };
    }

    /**
     * `[a, new C()]` that is an owning array: its entries are moved in. It is one when it goes where one is declared, or
     * when what it is given is destructible
     */
    private literal(node: Node, sink: Sink | undefined): string | undefined
    {
        const { classes } = this.declarations;
        const expected = sink?.expected === undefined ? undefined : classes.get(sink.expected)?.element;
        const entries = node['init'] as Node[];
        let element = expected;
        for (const entry of entries)
        {
            const value = entry['source'] as Node;
            const source = value['type'] === 'unary' && value['operator'] === 'move' ? value['operand'] : value;
            const className = isIdentifier(source) ? this.places.placeClass(source) : createdClass(source);
            if (element === undefined && isSole(classes, className) && classes.has(`${className}[]`))
                element = className;
        }
        if (element === undefined)
            return undefined;
        for (const entry of entries)
            this.evaluation.value(entry['source'], false, { expected: element });
        if (!sink)
            this.diagnostics.shared(node, element, 'this array would have no owner here: bind it to a local first');
        return `${element}[]`;
    }
}
