/** Checks a callback given to a method of an owning array: it is lent the elements, so it cannot keep one. */
import { isFunction, isIdentifier, visit, type Node } from '../ast.js';
import { classNameOf, isSole } from '../class-info.js';
import type { Declarations } from '../declarations.js';
import { isHeldSearch, type CallbackSignatures } from './callback-signatures.js';
import { countDeclarations } from './declared-names.js';
import type { Diagnostics } from './diagnostics.js';
import type { Locals } from './locals.js';
import type { Uses } from './uses.js';

export class CallbackCheck
{
    private readonly checkedCallbacks = new WeakSet<Node>();

    /** `checkFunction` checks a function of its own */
    constructor(private readonly declarations: Declarations, private readonly callbacks: CallbackSignatures, private readonly locals: Locals,
        private readonly uses: Uses, private readonly diagnostics: Diagnostics, private readonly checkFunction: (fn: Node) => void) { }

    /**
     * The callback is checked as an owned function lent the elements, so it cannot keep one. It takes nothing from the
     * scope it is written in: it sees copy values only.
     */
    check(node: Node, callee: Node): void
    {
        const callback = this.callbacks.callbackOf(node);
        const name = callee['name'] as string;
        const elements = callee['ownershipCallback'] as number[];
        const searched = callback?.['rewrittenFrom'] as string | undefined;
        const given = node['arguments'][0] as Node | undefined;
        if (given && isHeldSearch(given))
            visit(given['arguments'], inner =>
            {
                if (isIdentifier(inner) && this.locals.of(inner))
                    this.uses.touch(inner, 'read');
            });
        if (callback && isFunction(callback))
        {
            const declared = countDeclarations(callback);
            visit(callback['body'], inner =>
            {
                const local = isIdentifier(inner) && !declared.has(inner['name']) ? this.locals.of(inner) : undefined;
                if (!local)
                    return;
                if (searched)
                    this.uses.touch(inner, 'read');
                else if (local.ref || !local.info.copy)
                    this.diagnostics.error(inner, `A callback cannot capture '${inner['name']}': only copy values`);
            });
            if (searched || this.checkedCallbacks.has(callback))
                return;
            this.checkedCallbacks.add(callback);
            // (through a local: a field holding a function is not called as a method by the self-compiled compiler)
            const checkFunction = this.checkFunction;
            checkFunction(callback);
            return;
        }
        const { classes, functions, checked } = this.declarations;
        const fn = callback && isIdentifier(callback) && !this.locals.of(callback) ? functions.get(callback['name']) : undefined;
        if (!fn || !checked.has(fn))
            return this.diagnostics.error(callback ?? node, `'${name}' takes a callback written here or an 'owned' function: what another one keeps is unknown`);
        for (const index of elements)
        {
            const parameter = fn['parameters'][index];
            if (parameter && !parameter.borrow && isSole(classes, classNameOf(classes, parameter.declaredType)))
                this.diagnostics.error(callback!, `'${fn['name']}' takes ownership of '${parameter.name}': as a callback of '${name}' it can only borrow it`);
        }
    }
}
