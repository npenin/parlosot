/** Tells what a call given a callback lends and returns: that depends on the callback. */
import { isFunction, isIdentifier, memberName, visit, type Node } from '../ast.js';
import { classNameOf, isSole, type ClassInfo, type Method } from '../class-info.js';

/** `xs.indexOf(f())`: the callback is what a function given the argument returns (held-argument.ts) */
export function isHeldSearch(node: Node): boolean
{
    return node['type'] === 'call' && !!node['rewrittenFrom'] && isFunction(node['method']);
}

export class CallbackSignatures
{
    private readonly methods = new WeakMap<Node, Method>();

    constructor(private readonly classes: Map<string, ClassInfo>, private readonly functions: Map<string, Node | null>) { }

    /** the callback given to one of an owning array's methods, by the call `node` */
    callbackOf(node: Node): Node | undefined
    {
        if (node['method']?.['rewrittenFrom'] !== 'find')
        {
            const given = node['arguments'][0] as Node | undefined;
            return given && isHeldSearch(given) ? given['method']['body']['statements'][0]['value'] as Node : given;
        }
        let callback: Node | undefined;
        visit(node['method']['body'], inner =>
        {
            const method = inner['method'];
            if (inner['type'] === 'call' && method && memberName(method['type'] === 'member' ? method['member'] : method) === 'findIndex')
                callback = inner['arguments'][0];
        });
        return callback;
    }

    /**
     * What this call of `target` is: its callback decides whether the array is lent exclusively, and for `map`, `flatMap`
     * and `reduce` what comes back
     */
    methodCalled(node: Node, target: Method): Method
    {
        let called = this.methods.get(node);
        if (called)
            return called;
        const callback = this.callbackOf(node);
        const fn = callback && (isFunction(callback) ? callback : isIdentifier(callback) ? this.functions.get(callback['name']) ?? undefined : undefined);
        const name = target.node['name'] as string;
        // an element parameter borrows the array: readonly unless the callback says `borrow`
        if (fn && isFunction(callback!))
            for (const index of target.node['ownershipCallback'] as number[])
            {
                const parameter = fn['parameters'][index];
                if (parameter && !parameter.borrow && classNameOf(this.classes, parameter.declaredType))
                    parameter.borrow = 'shared';
            }
        const exclusive = target.exclusive || (target.node['ownershipCallback'] as number[]).some(index => fn?.['parameters'][index]?.borrow === 'exclusive');
        const signature: Node = { ...target.node };
        const returned = fn?.['returnType'] as Node | undefined;
        const resultClass = classNameOf(this.classes, returned);
        if (name === 'map' && isSole(this.classes, resultClass))
            signature['returnType'] = { name: `${resultClass}[]` };
        else if (name === 'flatMap' && isSole(this.classes, resultClass))
            signature['returnType'] = { name: resultClass };
        else if (name === 'reduce' && isSole(this.classes, resultClass))
        {
            signature['returnType'] = { name: resultClass };
            signature['parameters'] = [{ name: 'initial', declaredType: { name: resultClass } }];
        }
        called = { ...target, node: signature, exclusive };
        this.methods.set(node, called);
        return called;
    }
}
