/** Evaluates the callback and the arguments of a call, and tells what the reference it returns points into. */
import type { Node } from '../ast.js';
import { classNameOf, isSole, type ClassInfo } from '../class-info.js';
import type { Arguments } from './arguments.js';
import type { CallbackCheck } from './callback-check.js';
import type { Diagnostics } from './diagnostics.js';
import type { Reference } from './evaluation.js';
import type { Callee } from './places.js';
import { returnSources } from './return-sources.js';
import { union } from './state.js';
import type { Uses } from './uses.js';

export class CallEvaluation
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly uses: Uses, private readonly diagnostics: Diagnostics,
        private readonly callbackCheck: CallbackCheck, private readonly args: Arguments) { }

    /** `resolved`: what is called, when it is known */
    evaluate(node: Node, resolved: Callee | undefined): Reference | undefined
    {
        const callee = resolved?.fn;
        if (resolved?.method && callee!['name'] === 'drop' && isSole(this.classes, resolved.method.className))
            this.diagnostics.error(node, `'drop()' runs by itself when a '${resolved.method.className}' is destroyed: use 'drop <value>' to destroy it early`);

        let list = node['arguments'] as Node[];
        if (callee?.['ownershipCallback'])
        {
            this.callbackCheck.check(node, callee);
            // (what follows the callback: the first value of `reduce`)
            list = node['method']?.['rewrittenFrom'] === 'find' ? [] : list.slice(1);
        }
        const borrowed = this.args.evaluate(list, callee, resolved?.method && { node: resolved.receiver!, method: resolved.method });

        if (!callee?.['returnBorrow'])
            return undefined;
        // the result keeps borrowed whatever was borrowed for the parameters it may come from
        const sources = returnSources(callee);
        const from = typeof sources === 'string' ? [] : sources.map(source => borrowed.get(source));
        const owners = union(from.map(value => value?.owners));
        const className = classNameOf(this.classes, callee['returnType']);
        if (!className)
        {
            this.uses.keep(node, owners);
            return undefined;
        }
        return { owners, parents: union(from.map(value => value?.parents)), exclusive: callee['returnBorrow'].exclusive, className };
    }
}
