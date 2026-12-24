/** Finds what a call calls, and has it checked accordingly: an operation of a `Lend`, a callee that is followed, or another one. */
import type { Node } from '../ast.js';
import { isSole, type ClassInfo } from '../class-info.js';
import { lentType, type LendCall } from '../lend.js';
import type { CallEvaluation } from './call-evaluation.js';
import type { Evaluation, Reference } from './evaluation.js';
import type { KeptOutside } from './kept-outside.js';
import type { Places } from './places.js';
import type { UnknownReceiver } from './unknown-receiver.js';

export class Calls
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly places: Places, private readonly unknownReceiver: UnknownReceiver,
        private readonly keptOutside: KeptOutside, private readonly calls: CallEvaluation, private readonly evaluation: Evaluation) { }

    /** Evaluates a call. The result is the reference it returns, when the function returns a borrow. */
    call(node: Node): Reference | undefined
    {
        const lend = this.places.lendCall(node);
        if (lend)
        {
            this.lendOperation(node, lend);
            return undefined;
        }
        const resolved = this.places.calleeOf(node);
        if (!resolved?.method)
            this.unknownReceiver.evaluate(node);
        this.keptOutside.check(node, resolved?.fn);
        return this.calls.evaluate(node, resolved);
    }

    /** a `Lend` operation: the handle is only looked at, and `of` is given its value */
    private lendOperation(node: Node, call: LendCall): void
    {
        if (call.handle)
            this.evaluation.read(call.handle);
        else if (call.op === 'of')
        {
            const held = lentType(call.result);
            this.evaluation.value(node['arguments'][0], false, isSole(this.classes, held) ? { expected: held } : undefined);
        }
    }
}
