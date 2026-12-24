/** The ways of evaluating an expression, through which the files that each know some expressions reach one another. */
import type { Node } from '../ast.js';
import { classNameOf, isSole, type ClassInfo } from '../class-info.js';
import type { Loan } from './state.js';

/** where a value taken from an expression comes from: a new instance, a local, or unknown */
export type Origin = { from: 'new', className: string, dependencies?: Loan | undefined } | { from: 'local', name: string } | undefined;

/** a destination that keeps a single owner; `expected`: the destructible class it is declared to take */
export type Sink = { expected?: string | undefined };

/** the value of an expression that is a reference; `from` names the reference it was handed on from */
export type Reference = Loan & { className: string, from?: string };

export interface Evaluation
{
    /** an expression whose value is taken (initializer, argument, returned value, ...) */
    value(node: Node | undefined, intoLocal?: boolean, sink?: Sink): Origin;
    /** an expression that only looks at the object: a condition, a comparison */
    read(node: Node | undefined): void;
    /** an expression used in a way that may keep the object */
    evaluate(node: Node | undefined): void;
    /** the reference an expression makes; `undefined`, with nothing evaluated, when it makes none */
    borrowOf(node: Node): Reference | undefined;
    /** a call; the result is the reference it returns, when the function returns a borrow */
    call(node: Node): Reference | undefined;
}

/** where a value goes that keeps one owner, given the type it is declared with */
export function sinkFor(classes: Map<string, ClassInfo>, type: Node | undefined): Sink
{
    const className = classNameOf(classes, type);
    return isSole(classes, className) ? { expected: className } : {};
}
