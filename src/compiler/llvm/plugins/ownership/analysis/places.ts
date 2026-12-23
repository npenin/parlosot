/** Tells what an expression names, without evaluating it: a place and its class, a field that borrows or owns, a callee. */
import { isBorrow, isIdentifier, memberName, receiverOf, rootOf, type Node } from '../ast.js';
import { classNameOf, type ClassInfo, type Method } from '../class-info.js';
import { lendCall, type LendCall } from '../lend.js';
import { elementClass } from '../owned-array.js';
import type { CallbackSignatures } from './callback-signatures.js';
import type { Local, Locals } from './locals.js';

/** `w.field`, where `field` holds a borrow and `local` is what the path starts from */
export type BorrowField = { local: Local, exclusive: boolean, className: string };

/** what a call calls; `method` when its receiver is followed */
export type Callee = { fn: Node, receiver?: Node, method?: Method };

export class Places
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly functions: Map<string, Node | null>,
        private readonly locals: Locals, private readonly callbacks: CallbackSignatures) { }

    /**
     * The class of what a place names, when it can be borrowed: a local, a field of a place holding an object, or the
     * result of a call returning a borrow.
     */
    placeClass(node: Node | undefined): string | undefined
    {
        if (!node)
            return undefined;
        if (isIdentifier(node))
            return this.locals.of(node)?.className;
        if (node['type'] === 'member')
        {
            const source = this.placeClass(node['source']);
            const info = source === undefined ? undefined : this.classes.get(source);
            const field = memberName(node['member']);
            const name = elementClass(info, node['member']) ?? info?.borrowFields.get(field)?.className ?? info?.fieldClasses.get(field);
            return name !== undefined && this.classes.has(name) ? name : undefined;
        }
        return this.returnsBorrow(node) ? classNameOf(this.classes, this.calleeOf(node)!.fn['returnType']) : undefined;
    }

    /** the class of the elements of an owning array */
    elementsOf(node: Node): string | undefined
    {
        return this.classes.get(this.placeClass(node) ?? '')?.element;
    }

    /** `w.field` where `field` holds a borrow and `w` is a tracked value or reference */
    borrowField(node: Node | undefined): BorrowField | undefined
    {
        if (node?.['type'] !== 'member')
            return undefined;
        const source = node['source'];
        const local = this.locals.of(source);
        const className = local?.className ?? this.borrowField(source)?.className;
        const field = className ? this.classes.get(className)?.borrowFields.get(memberName(node['member'])) : undefined;
        if (!field || !this.classes.has(field.className))
            return undefined;
        return { local: this.locals.of(rootOf(node))!, exclusive: field.exclusive, className: field.className };
    }

    /** the class of `a.field` when that field's object belongs to `a` */
    owningField(node: Node | undefined): string | undefined
    {
        if (node?.['type'] !== 'member')
            return undefined;
        const source = this.placeClass(node['source']);
        if (source === undefined)
            return undefined;
        const info = this.classes.get(source)!;
        return elementClass(info, node['member']) ?? info.owning.get(memberName(node['member']));
    }

    /** the class of what `clone x` duplicates; `undefined` when it is not a clone of an object */
    clonedClass(node: Node): string | undefined
    {
        return node['type'] === 'unary' && node['operator'] === 'clone' ? this.placeClass(node['operand']) : undefined;
    }

    /** whether the value of this expression is a reference */
    isReference(node: Node | undefined): boolean
    {
        if (!node)
            return false;
        if (this.borrowField(node))
            return true;
        if (isBorrow(node))
            return this.placeClass(node['operand']) !== undefined;
        if (node['type'] === 'ternary')
            return this.isReference(node['second']) && this.isReference(node['third']);
        return !!this.locals.of(node)?.ref || this.returnsBorrow(node);
    }

    returnsBorrow(node: Node | undefined): boolean
    {
        return node?.['type'] === 'call' && !!this.calleeOf(node)?.fn['returnBorrow'];
    }

    /** the function or method called, when it is one of this module */
    calleeOf(node: Node): Callee | undefined
    {
        const method = node['method'];
        if (!node['source'] && isIdentifier(method) && !this.locals.of(method))
        {
            const fn = this.functions.get(method['name']);
            return fn ? { fn } : undefined;
        }
        // `xs.find(f)` was rewritten into a function given `xs`
        const found = method?.['rewrittenFrom'] === 'find';
        const receiver: Node | undefined = found ? node['arguments'][0] : receiverOf(node);
        if (!receiver)
            return undefined;
        const className = this.placeClass(receiver);
        const name = found ? 'find' : memberName(node['source'] ? method : method['member']);
        const target = className === undefined ? undefined : this.classes.get(className)!.methods.get(name);
        if (target?.node['ownershipCallback'])
        {
            const called = this.callbacks.methodCalled(node, target);
            return { fn: called.node, receiver, method: called };
        }
        return target && { fn: target.node, receiver, method: target };
    }

    /** the class of what a call hands over to its caller */
    resultClass(node: Node): string | undefined
    {
        const lend = this.lendCall(node);
        if (lend)
            return this.classes.has(lend.result) ? lend.result : undefined;
        const callee = this.calleeOf(node)?.fn;
        return callee && !callee['returnBorrow'] ? classNameOf(this.classes, callee['returnType']) : undefined;
    }

    /** what a call asks of a `Lend`, if anything */
    lendCall(node: Node): LendCall | undefined
    {
        return lendCall(node, receiver => this.placeClass(receiver));
    }
}
