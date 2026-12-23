/** Expressions of which only one part may be evaluated: `?:`, `&&`, `||` and `??`. */
import type { Node } from '../ast.js';
import { isSole, type ClassInfo } from '../class-info.js';
import type { Evaluation, Origin, Sink } from './evaluation.js';
import type { Flow } from './flow.js';
import type { Locals } from './locals.js';

const logical = new Set(['&&', '||', '??']);

export function isChoice(node: Node): boolean
{
    return node['type'] === 'ternary' || node['type'] === 'binary' && logical.has(node['operator']);
}

export class Choices
{
    constructor(private readonly classes: Map<string, ClassInfo>, private readonly locals: Locals, private readonly flow: Flow, private readonly evaluation: Evaluation) { }

    /** the value of the choice is taken */
    value(node: Node, sink: Sink | undefined): Origin
    {
        if (node['type'] === 'ternary')
        {
            this.evaluation.read(node['first']);
            let first: Origin, second: Origin;
            this.flow.either(() => first = this.evaluation.value(node['second'], false, sink), () => second = this.evaluation.value(node['third'], false, sink));
            return this.eitherOrigin(first, second);
        }
        const first = this.evaluation.value(node['left'], false, sink);
        let second: Origin;
        this.flow.either(() => second = this.evaluation.value(node['right'], false, sink), () => { });
        return this.eitherOrigin(first, second);
    }

    evaluate(node: Node): void
    {
        if (node['type'] === 'ternary')
        {
            this.evaluation.read(node['first']);
            this.flow.either(() => this.evaluation.evaluate(node['second']), () => this.evaluation.evaluate(node['third']));
            return;
        }
        this.evaluation.read(node['left']);
        this.flow.either(() => this.evaluation.read(node['right']), () => { });
    }

    /** the origin of a choice between two values: only destructible ones need to be remembered */
    private eitherOrigin(first: Origin, second: Origin): Origin
    {
        const className = (origin: Origin) => origin?.from === 'new' ? origin.className : origin?.from === 'local' ? this.locals.get(origin.name)!.className : undefined;
        const sole = [className(first), className(second)].find(name => isSole(this.classes, name));
        return sole === undefined ? undefined : { from: 'new', className: sole };
    }
}
