/** The names of a function that are followed, and what is true of each wherever it is used. */
import { isIdentifier, type Node } from '../ast.js';
import type { ClassInfo } from '../class-info.js';
import type { CurrentState } from './current-state.js';
import { countDeclarations } from './declared-names.js';

export type Local = {
    className: string;
    info: ClassInfo;
    /** its `let` statement; absent for a parameter */
    declaration?: Node;
    origins: Set<string>;
    unknownOrigin: boolean;
    /** a use that may keep the pointer */
    escapes: boolean;
    /** holds a reference, not the value */
    ref: boolean;
};

export class Locals
{
    private readonly locals = new Map<string, Local>();
    /** how many times each name is declared */
    private readonly declarations: Map<string, number>;
    /** the names declared by a loop over an owning array */
    private readonly loopNames = new Set<string>();

    constructor(fn: Node, private readonly classes: Map<string, ClassInfo>, private readonly current: CurrentState)
    {
        this.declarations = countDeclarations(fn);
    }

    /** Starts tracking a name. A shadowed name is left alone: the analysis follows names, not bindings. */
    declare(name: unknown, className: string): Local | undefined
    {
        if (typeof name !== 'string' || this.declarations.get(name) !== 1)
            return undefined;
        let local = this.locals.get(name);
        if (!local)
            this.locals.set(name, local = { className, info: this.classes.get(className)!, origins: new Set(), unknownOrigin: false, escapes: false, ref: false });
        this.current.markPresent(name);
        return local;
    }

    declareThis(className: string): Local
    {
        this.declarations.set('this', 1);
        return this.declare('this', className)!;
    }

    /** the variable of a loop over an owning array, one name for all such loops; `undefined` when something else has it */
    declareElement(name: string, className: string): Local | undefined
    {
        if (this.declarations.has(name) && !this.loopNames.has(name))
            return undefined;
        this.declarations.set(name, 1);
        this.loopNames.add(name);
        this.locals.delete(name);
        return this.declare(name, className);
    }

    /** whether the function declares the name, followed or not */
    declares(name: string): boolean
    {
        return this.declarations.has(name);
    }

    get(name: string): Local | undefined
    {
        return this.locals.get(name);
    }

    /** the local an identifier names */
    of(node: Node | undefined): Local | undefined
    {
        return isIdentifier(node) ? this.locals.get(node!['name']) : undefined;
    }

    all(): Map<string, Local>
    {
        return this.locals;
    }
}
